/**
 * WingStats data layer on Cloudflare D1 (SQLite).
 * Replaces the DynamoDB module; same exported functions and return shapes.
 */
import { env } from "cloudflare:workers";
import type { Game, PlayerScore, ScoreBreakdown } from "@/types/wingspan";
import { loadPlayerDirectory, type PlayerDirectory } from "./players";

const db = () => env.DB;

export interface PlayerStats {
  playerName: string;
  discordUsername?: string;
  aliases?: string[];
  gamesPlayed: number;
  totalWins: number;
  winRate: number;
  averageScore: number;
  highScore: number;
  lowScore: number;
  categoryAverages: ScoreBreakdown;
}

interface PlayerInput {
  name: string;
  birds: number;
  bonus: number;
  endOfRound: number;
  eggs: number;
  cachedFood: number;
  tuckedCards: number;
  nectar: number;
  duetTokens: number;
}

export interface CreateGameInput {
  playedAt: string;
  players: PlayerInput[];
  uploadedBy?: string;
  imageUrl?: string;
}

interface UpdateGameInput {
  playedAt: string;
  players: PlayerInput[];
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function rowToPlayerScore(row: any): PlayerScore {
  return {
    id: row.id,
    gameId: row.game_id,
    playerName: row.player_name,
    discordUsername: row.discord_username ?? undefined,
    position: row.position,
    scores: {
      birds: row.birds,
      bonus: row.bonus,
      endOfRound: row.end_of_round,
      eggs: row.eggs,
      cachedFood: row.cached_food,
      tuckedCards: row.tucked_cards,
      nectar: row.nectar,
      duetTokens: row.duet_tokens,
    },
    totalScore: row.total_score,
    isWinner: !!row.is_winner,
  };
}

function rowToGame(row: any, players: PlayerScore[]): Game {
  return {
    id: row.id,
    playedAt: row.played_at,
    playerCount: row.player_count,
    uploadedBy: row.uploaded_by,
    imageUrl: row.image_url ?? undefined,
    createdAt: row.created_at,
    players,
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const placeholders = (n: number) => Array(n).fill("?").join(",");

async function fetchGamesWithPlayers(gameIds: string[]): Promise<Game[]> {
  if (gameIds.length === 0) return [];
  const games = new Map<string, unknown>();
  const playersByGame = new Map<string, PlayerScore[]>();
  // D1 caps bound parameters per statement, so query in chunks.
  for (let i = 0; i < gameIds.length; i += 90) {
    const chunk = gameIds.slice(i, i + 90);
    const [g, p] = await db().batch([
      db().prepare(`SELECT * FROM games WHERE id IN (${placeholders(chunk.length)})`).bind(...chunk),
      db().prepare(`SELECT * FROM player_scores WHERE game_id IN (${placeholders(chunk.length)}) ORDER BY position`).bind(...chunk),
    ]);
    for (const row of g.results as { id: string }[]) games.set(row.id, row);
    for (const row of p.results as { game_id: string }[]) {
      if (!playersByGame.has(row.game_id)) playersByGame.set(row.game_id, []);
      playersByGame.get(row.game_id)!.push(rowToPlayerScore(row));
    }
  }
  return gameIds.filter((id) => games.has(id)).map((id) => rowToGame(games.get(id), playersByGame.get(id) ?? []));
}

function scorePlayers(players: PlayerInput[]) {
  const scored = players.map((player, index) => {
    const scores: ScoreBreakdown = {
      birds: player.birds,
      bonus: player.bonus,
      endOfRound: player.endOfRound,
      eggs: player.eggs,
      cachedFood: player.cachedFood,
      tuckedCards: player.tuckedCards,
      nectar: player.nectar,
      duetTokens: player.duetTokens,
    };
    const totalScore = Object.values(scores).reduce((sum, val) => sum + val, 0);
    return { name: player.name, scores, totalScore, position: index + 1 };
  });
  const maxScore = Math.max(...scored.map((p) => p.totalScore));
  return { scored, maxScore };
}

function playerInserts(gameId: string, playedAt: string, players: PlayerInput[], dir: PlayerDirectory) {
  const { scored, maxScore } = scorePlayers(players);
  const rows: PlayerScore[] = [];
  const statements = scored.map((p) => {
    const id = crypto.randomUUID();
    const isWinner = p.totalScore === maxScore;
    const discordUsername = dir.getDiscordUsername(p.name);
    rows.push({ id, gameId, playerName: p.name, discordUsername: discordUsername ?? undefined, position: p.position, scores: p.scores, totalScore: p.totalScore, isWinner });
    return db().prepare(
      `INSERT INTO player_scores
         (id, game_id, player_name, discord_username, position,
          birds, bonus, end_of_round, eggs, cached_food,
          tucked_cards, nectar, duet_tokens, total_score, is_winner, played_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(
      id, gameId, p.name, discordUsername ?? null, p.position,
      p.scores.birds, p.scores.bonus, p.scores.endOfRound, p.scores.eggs, p.scores.cachedFood,
      p.scores.tuckedCards, p.scores.nectar, p.scores.duetTokens, p.totalScore, isWinner ? 1 : 0, playedAt,
    );
  });
  return { statements, rows, maxScore };
}

// ============================================
// Games
// ============================================

export async function createGame(input: CreateGameInput): Promise<Game> {
  const dir = await loadPlayerDirectory();
  const gameId = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const playedAt = new Date(input.playedAt).toISOString();
  const { statements, rows, maxScore } = playerInserts(gameId, playedAt, input.players, dir);

  // db.batch() runs as a single transaction.
  await db().batch([
    db().prepare(
      `INSERT INTO games (id, played_at, player_count, uploaded_by, image_url, created_at, winning_score)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(gameId, playedAt, input.players.length, input.uploadedBy ?? "anonymous", input.imageUrl ?? null, createdAt, maxScore),
    ...statements,
  ]);

  return {
    id: gameId,
    playedAt,
    playerCount: input.players.length,
    uploadedBy: input.uploadedBy ?? "anonymous",
    imageUrl: input.imageUrl,
    createdAt,
    players: rows,
  };
}

export async function getGame(gameId: string): Promise<Game | null> {
  const [game] = await fetchGamesWithPlayers([gameId]);
  return game ?? null;
}

export async function getRecentGames(limit: number = 10): Promise<Game[]> {
  const { results } = await db().prepare("SELECT id FROM games ORDER BY played_at DESC LIMIT ?").bind(limit).all<{ id: string }>();
  return fetchGamesWithPlayers(results.map((r) => r.id));
}

export async function getAllGames(): Promise<Game[]> {
  const { results } = await db().prepare("SELECT id FROM games ORDER BY played_at DESC").all<{ id: string }>();
  return fetchGamesWithPlayers(results.map((r) => r.id));
}

async function getGamesByNames(names: string[], limit?: number): Promise<Game[]> {
  if (names.length === 0) return [];
  const { results } = await db().prepare(
    `SELECT DISTINCT g.id, g.played_at FROM games g
     JOIN player_scores ps ON ps.game_id = g.id
     WHERE ps.player_name COLLATE NOCASE IN (${placeholders(names.length)})
     ORDER BY g.played_at DESC ${limit ? "LIMIT ?" : ""}`
  ).bind(...names, ...(limit ? [limit] : [])).all<{ id: string }>();
  return fetchGamesWithPlayers(results.map((r) => r.id));
}

export async function getGamesByPlayer(playerName: string, limit?: number): Promise<Game[]> {
  return getGamesByNames([playerName], limit);
}

export async function updateGame(gameId: string, input: UpdateGameInput): Promise<Game | null> {
  const existing = await getGame(gameId);
  if (!existing) return null;
  const dir = await loadPlayerDirectory();
  const playedAt = new Date(input.playedAt).toISOString();
  const { statements, rows, maxScore } = playerInserts(gameId, playedAt, input.players, dir);

  await db().batch([
    db().prepare("UPDATE games SET played_at = ?, player_count = ?, winning_score = ? WHERE id = ?")
      .bind(playedAt, input.players.length, maxScore, gameId),
    db().prepare("DELETE FROM player_scores WHERE game_id = ?").bind(gameId),
    ...statements,
  ]);

  return { ...existing, playedAt, playerCount: input.players.length, players: rows };
}

export async function deleteGame(gameId: string): Promise<boolean> {
  // Delete children explicitly: D1 enforces foreign keys, but be explicit rather than rely on cascade.
  const [, games] = await db().batch([
    db().prepare("DELETE FROM player_scores WHERE game_id = ?").bind(gameId),
    db().prepare("DELETE FROM games WHERE id = ?").bind(gameId),
  ]);
  return (games.meta.changes ?? 0) > 0;
}

// ============================================
// Player stats
// ============================================

interface NameAggregate {
  player_name: string;
  games_played: number;
  total_wins: number;
  sum_total: number;
  high_score: number;
  low_score: number;
  sum_birds: number;
  sum_bonus: number;
  sum_end_of_round: number;
  sum_eggs: number;
  sum_cached_food: number;
  sum_tucked_cards: number;
  sum_nectar: number;
  sum_duet_tokens: number;
}

const AGGREGATE_SQL = `SELECT
   player_name,
   COUNT(*) AS games_played,
   SUM(is_winner) AS total_wins,
   SUM(total_score) AS sum_total,
   MAX(total_score) AS high_score,
   MIN(total_score) AS low_score,
   SUM(birds) AS sum_birds,
   SUM(bonus) AS sum_bonus,
   SUM(end_of_round) AS sum_end_of_round,
   SUM(eggs) AS sum_eggs,
   SUM(cached_food) AS sum_cached_food,
   SUM(tucked_cards) AS sum_tucked_cards,
   SUM(nectar) AS sum_nectar,
   SUM(duet_tokens) AS sum_duet_tokens
 FROM player_scores
 WHERE total_score > 0`; // total 0 = unread score awaiting manual entry (see /games/fix)

/** Combine per-name aggregates into one player's stats. */
function combine(rows: NameAggregate[], base: Pick<PlayerStats, "playerName" | "discordUsername" | "aliases">): PlayerStats | null {
  const n = rows.reduce((s, r) => s + r.games_played, 0);
  if (n === 0) return null;
  const sum = (k: keyof NameAggregate) => rows.reduce((s, r) => s + (r[k] as number), 0);
  const wins = sum("total_wins");
  return {
    ...base,
    gamesPlayed: n,
    totalWins: wins,
    winRate: wins / n,
    averageScore: sum("sum_total") / n,
    highScore: Math.max(...rows.map((r) => r.high_score)),
    lowScore: Math.min(...rows.map((r) => r.low_score)),
    categoryAverages: {
      birds: sum("sum_birds") / n,
      bonus: sum("sum_bonus") / n,
      endOfRound: sum("sum_end_of_round") / n,
      eggs: sum("sum_eggs") / n,
      cachedFood: sum("sum_cached_food") / n,
      tuckedCards: sum("sum_tucked_cards") / n,
      nectar: sum("sum_nectar") / n,
      duetTokens: sum("sum_duet_tokens") / n,
    },
  };
}

async function aggregatesFor(names: string[]): Promise<NameAggregate[]> {
  if (names.length === 0) return [];
  const { results } = await db().prepare(
    `${AGGREGATE_SQL} AND player_name COLLATE NOCASE IN (${placeholders(names.length)}) GROUP BY player_name`
  ).bind(...names).all<NameAggregate>();
  return results;
}

export async function calculatePlayerStats(playerName: string): Promise<PlayerStats | null> {
  return combine(await aggregatesFor([playerName]), { playerName });
}

export async function calculateDiscordUserStats(discordUsername: string): Promise<PlayerStats | null> {
  const dir = await loadPlayerDirectory();
  const names = dir.getWingspanNames(discordUsername);
  if (names.length === 0) return null;
  return combine(await aggregatesFor(names), { playerName: discordUsername, discordUsername, aliases: names });
}

export async function getGamesByDiscordUser(discordUsername: string, limit?: number): Promise<Game[]> {
  const dir = await loadPlayerDirectory();
  return getGamesByNames(dir.getWingspanNames(discordUsername), limit);
}

export async function calculatePlayerStatsAggregated(name: string): Promise<PlayerStats | null> {
  const identity = (await loadPlayerDirectory()).resolvePlayerIdentity(name);
  if (identity.isRegistered && identity.discordUsername) return calculateDiscordUserStats(identity.discordUsername);
  return calculatePlayerStats(name);
}

export async function getGamesByPlayerAggregated(name: string, limit?: number): Promise<Game[]> {
  const identity = (await loadPlayerDirectory()).resolvePlayerIdentity(name);
  return getGamesByNames(identity.wingspanNames, limit);
}

// ============================================
// Leaderboard
// ============================================

export async function getAllPlayerNames(): Promise<string[]> {
  const { results } = await db().prepare("SELECT DISTINCT player_name FROM player_scores ORDER BY player_name").all<{ player_name: string }>();
  return results.map((r) => r.player_name);
}

export async function getLeaderboard(): Promise<PlayerStats[]> {
  const [dir, { results }] = await Promise.all([
    loadPlayerDirectory(),
    db().prepare(`${AGGREGATE_SQL} GROUP BY player_name`).all<NameAggregate>(),
  ]);

  // Group every name's rows under one identity: the Discord user if registered, else the name itself.
  const groups = new Map<string, { rows: NameAggregate[]; base: Pick<PlayerStats, "playerName" | "discordUsername" | "aliases"> }>();
  for (const row of results) {
    const identity = dir.resolvePlayerIdentity(row.player_name);
    const key = identity.discordUsername ? `d:${identity.discordUsername.toLowerCase()}` : `n:${row.player_name.toLowerCase()}`;
    if (!groups.has(key)) {
      groups.set(key, {
        rows: [],
        base: identity.discordUsername
          ? { playerName: identity.discordUsername, discordUsername: identity.discordUsername, aliases: identity.wingspanNames }
          : { playerName: row.player_name },
      });
    }
    groups.get(key)!.rows.push(row);
  }

  return [...groups.values()]
    .map((g) => combine(g.rows, g.base))
    .filter((s): s is PlayerStats => !!s && s.gamesPlayed >= 1)
    .sort((a, b) => b.averageScore - a.averageScore);
}
