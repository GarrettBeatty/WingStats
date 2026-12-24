/**
 * Bettor-vs-bettor challenges. Three kinds:
 *
 * - table:  one side of a line on an open /startgame table (see betting.ts)
 * - duel:   "I outscore you in our next game together". No table needed; the
 *           next uploaded game with both players settles it, and a tie refunds
 * - future: one side of a month-long futures line, settled at season end
 *
 * The challenger backs their side and the opponent takes the other. Both put
 * up the same stake and the winner takes both.
 */
import type { Game } from "@/types/wingspan";
import { getAllGames } from "@/lib/db";
import { loadPlayerDirectory, type PlayerDirectory } from "@/lib/players";
import { participants } from "@/lib/analytics";
import { buildBoard } from "@/lib/board";
import {
  BetError,
  challengeView,
  createChallenge as createTableChallenge,
  credit,
  db,
  debit,
  now,
  respondToChallenge as respond,
  type ChallengeRow,
  type ChallengeView,
} from "@/lib/betting";
import { currentSeason, futuresBoard, housekeeping } from "@/lib/seasons";

export interface ChallengeInput {
  challenger: string;
  opponent: string;
  /** Empty for a duel; a futures id for a futures challenge; otherwise a table line. */
  selection?: string | null;
  tableId?: number | null;
  stake: number;
  channelId?: string | null;
}

export interface CreatedChallenge {
  challenge: ChallengeView;
  balance: number;
  /** The model's chance the challenger's side wins, for context. */
  probability: number | null;
}

/** A Discord name's player id (as used in games), or null if they've never been linked to a Wingspan name. */
function playerId(name: string, dir: PlayerDirectory): string | null {
  const identity = dir.resolvePlayerIdentity(name);
  return identity.isRegistered && identity.discordUsername ? identity.discordUsername.toLowerCase() : null;
}

export async function createChallenge(input: ChallengeInput): Promise<CreatedChallenge> {
  await housekeeping();
  const c = input.challenger.toLowerCase();
  const o = input.opponent.toLowerCase();
  if (c === o) throw new BetError("You can't challenge yourself");
  const selection = input.selection?.trim() || null;

  if (!selection) return createDuel(c, o, input);
  if (selection.startsWith("future:")) return createFutureChallenge(c, o, selection, input);

  const { challenge, balance } = await createTableChallenge(c, o, input.tableId ?? null, selection, input.stake, input.channelId ?? null);
  const table = await db().prepare("SELECT board FROM bet_tables WHERE id = ?").bind(challenge.tableId).first<{ board: string }>();
  const board = table ? (JSON.parse(table.board) as { board: { markets: { selections: { id: string; probability: number }[] }[] } }).board : null;
  const probability = board?.markets.flatMap((m) => m.selections).find((s) => s.id === selection)?.probability ?? null;
  return { challenge, balance, probability };
}

async function createDuel(c: string, o: string, input: ChallengeInput): Promise<CreatedChallenge> {
  const [games, dir] = await Promise.all([getAllGames(), loadPlayerDirectory()]);
  const me = playerId(c, dir);
  const them = playerId(o, dir);
  if (!me) throw new BetError("Duels are between players, and you haven't played a game yet. Pick a line to challenge them on instead.");
  if (!them) throw new BetError(`${input.opponent} hasn't played a game yet, so there's nothing to duel on. Pick a line instead.`);

  const open = await db()
    .prepare(
      `SELECT id FROM challenges WHERE kind = 'duel' AND status IN ('pending', 'accepted')
         AND ((challenger = ?1 AND opponent = ?2) OR (challenger = ?2 AND opponent = ?1))`,
    )
    .bind(c, o)
    .first<{ id: number }>();
  if (open) throw new BetError(`You two already have a duel going (#${open.id}). It settles on your next game together.`);

  // The model's head-to-head chance, so both sides know what they're getting into.
  let probability: number | null = null;
  try {
    const board = buildBoard(games, dir, [me, them]);
    probability = board.markets.find((m) => m.id === "winner")?.selections.find((s) => s.id === `winner:${me}`)?.probability ?? null;
  } catch {
    probability = null;
  }

  const balance = await debit(c, input.stake);
  const row = await db()
    .prepare(
      `INSERT INTO challenges (kind, challenger, opponent, selection_id, label, market_title, stake, created_at, channel_id)
       VALUES ('duel', ?, ?, ?, ?, 'Next game together', ?, ?, ?) RETURNING *`,
    )
    .bind(c, o, `duel:${me}:${them}`, `${c} outscores ${o}`, input.stake, now(), input.channelId ?? null)
    .first<ChallengeRow>();
  return { challenge: challengeView(row!), balance, probability };
}

async function createFutureChallenge(c: string, o: string, selection: string, input: ChallengeInput): Promise<CreatedChallenge> {
  const board = await futuresBoard();
  const [, season, , backed] = selection.split(":");
  if (season !== board.season) throw new BetError("That season is over");
  const market = board.markets.find((m) => m.selections.some((s) => s.id === selection));
  const sel = market?.selections.find((s) => s.id === selection);
  if (!market || !sel) throw new BetError("That futures line isn't on the board right now");

  // Same rule as everywhere: if you're in the race you can only back yourself,
  // and nobody takes the "no" on themselves.
  const inRace = (name: string) => market.selections.some((s) => s.id.endsWith(`:${name}`));
  if (inRace(c) && backed !== c) throw new BetError(`You're in the ${market.title.toLowerCase()} race, so you can only back yourself`);
  if (backed === o) throw new BetError(`${input.opponent} can't take the other side of a line about themselves`);

  const balance = await debit(c, input.stake);
  const row = await db()
    .prepare(
      `INSERT INTO challenges (kind, season, challenger, opponent, selection_id, label, market_title, stake, created_at, channel_id)
       VALUES ('future', ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    )
    .bind(season, c, o, sel.id, sel.label, market.title, input.stake, now(), input.channelId ?? null)
    .first<ChallengeRow>();
  return { challenge: challengeView(row!), balance, probability: sel.probability };
}

export async function respondToChallenge(id: number, username: string, accept: boolean) {
  await housekeeping();
  return respond(id, username, accept, currentSeason().season);
}

// ------------------------------------------------------------------ settling

export interface SettledDuel {
  id: number;
  challenger: string;
  opponent: string;
  stake: number;
  /** null when they tied and both got their stake back. */
  winner: string | null;
  scores: Record<string, number>;
  channelId: string | null;
}

/** Settle accepted duels between two players who were both in this game. */
export async function settleDuels(game: Game, dir?: PlayerDirectory): Promise<SettledDuel[]> {
  const directory = dir ?? (await loadPlayerDirectory());
  const scored = { ...game, players: game.players.filter((p) => p.totalScore > 0) };
  const score = new Map(participants(scored, directory).map((p) => [p.id, p.score]));
  if (score.size < 2) return [];

  const { results } = await db()
    .prepare("SELECT * FROM challenges WHERE kind = 'duel' AND status = 'accepted' AND accepted_at <= ?")
    .bind(game.createdAt)
    .all<ChallengeRow>();
  const settled: SettledDuel[] = [];
  const at = now();
  for (const c of results) {
    const [, me, them] = c.selection_id.split(":");
    if (!score.has(me) || !score.has(them)) continue;
    const a = score.get(me)!;
    const b = score.get(them)!;
    const winner = a > b ? c.challenger : b > a ? c.opponent : null;
    const res = await db()
      .prepare(
        "UPDATE challenges SET status = ?, winner = ?, settled_at = ?, game_id = ?, announced = 0 WHERE id = ? AND status = 'accepted'",
      )
      .bind(winner ? "settled" : "void", winner, at, game.id, c.id)
      .run();
    if (!res.meta.changes) continue;
    await db().batch(winner ? [credit(winner, c.stake * 2)] : [credit(c.challenger, c.stake), credit(c.opponent, c.stake)]);
    settled.push({ id: c.id, challenger: c.challenger, opponent: c.opponent, stake: c.stake, winner, scores: { [c.challenger]: a, [c.opponent]: b }, channelId: c.channel_id });
  }
  return settled;
}

// -------------------------------------------------------------- announcing

export interface ChallengeResult extends ChallengeView {
  channelId: string | null;
}

/**
 * Settled duels and futures challenges nobody has posted yet. The bot posts
 * duels from its own uploads right away, so give it a minute first.
 */
export async function unannouncedChallenges(): Promise<ChallengeResult[]> {
  await housekeeping();
  const cutoff = new Date(Date.now() - 60_000).toISOString();
  const { results } = await db()
    .prepare("SELECT * FROM challenges WHERE announced = 0 AND settled_at < ? ORDER BY id")
    .bind(cutoff)
    .all<ChallengeRow>();
  const fallback = await db()
    .prepare("SELECT channel_id FROM challenges WHERE channel_id IS NOT NULL ORDER BY id DESC LIMIT 1")
    .first<{ channel_id: string }>();
  return results.map((r) => ({ ...challengeView(r), channelId: r.channel_id ?? fallback?.channel_id ?? null }));
}

export async function markChallengesAnnounced(ids: number[]) {
  if (!ids.length) return;
  await db().batch(ids.map((id) => db().prepare("UPDATE challenges SET announced = 1 WHERE id = ?").bind(id)));
}
