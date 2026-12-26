/**
 * Play-money betting on the sportsbook board.
 *
 * Flow: a /play lobby (lobbies.ts) opens a table for tonight's lineup (the board's markets are
 * frozen then), people bet seeds until the table locks, and the first game
 * uploaded with exactly that lineup settles every bet. Tables that never get
 * a game are voided after EXPIRE_HOURS and their stakes refunded.
 *
 * Lines move with the money: each bet nudges its selection's price, so a
 * heavily backed side gets more expensive and the other side cheaper.
 *
 * Players at a table may only bet on lines that back themselves (see
 * `backs` in board.ts), so nobody can profit from playing badly.
 */
import { env } from "cloudflare:workers";
import type { Game } from "@/types/wingspan";
import { getAllGames } from "@/lib/db";
import { loadPlayerDirectory, type PlayerDirectory } from "@/lib/players";
import { identityOf, participants } from "@/lib/analytics";
import { backs, buildBoard, gradeBoard, type Board, type Selection } from "@/lib/board";

export const START_BALANCE = 1000;
export const BAILOUT_BALANCE = 100;
export const DEFAULT_LOCK_MINUTES = 10;
export const MAX_LOCK_MINUTES = 120;
export const MAX_LEGS = 4;
/** How many seeds of betting it takes to move a line halfway toward the money. */
export const LIQUIDITY = 1500;
const EXPIRE_HOURS = 12;
const BAILOUT_COOLDOWN_HOURS = 24;

export const db = () => env.DB;
export const now = () => new Date().toISOString();
export const clamp = (p: number) => Math.min(Math.max(p, 0.01), 0.99);
const round3 = (p: number) => Math.round(p * 1000) / 1000;

export class BetError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

interface Snapshot {
  board: Board;
  playerIds: string[];
}

interface TableRow {
  id: number;
  created_at: string;
  created_by: string;
  lineup_key: string;
  board: string;
  locks_at: string;
  status: "open" | "settled" | "void";
  game_id: string | null;
  settled_at: string | null;
  channel_id: string | null;
  lock_announced: number;
}

export interface BetRow {
  id: number;
  table_id: number;
  username: string;
  legs: string;
  stake: number;
  payout: number;
  status: "open" | "won" | "lost" | "void";
  created_at: string;
  settled_at: string | null;
}

export type ChallengeKind = "table" | "duel" | "future";

export interface ChallengeRow {
  id: number;
  kind: ChallengeKind;
  table_id: number | null;
  season: string | null;
  challenger: string;
  opponent: string;
  selection_id: string;
  label: string;
  market_title: string;
  stake: number;
  status: "pending" | "accepted" | "declined" | "settled" | "void";
  winner: string | null;
  created_at: string;
  accepted_at: string | null;
  settled_at: string | null;
  game_id: string | null;
  channel_id: string | null;
  announced: number;
}

export interface LobbyRow {
  id: number;
  host: string;
  stake: number;
  invite_only: number;
  lock_minutes: number;
  status: "open" | "started" | "settled" | "expired" | "cancelled" | "void";
  table_id: number | null;
  created_at: string;
  expires_at: string;
  settled_at: string | null;
  channel_id: string | null;
  message_id: string | null;
  closed_announced: number;
}

/** What the players in a /play game put up. The top scorer among them takes it; ties split it. */
export interface PotView {
  lobbyId: number;
  tableId: number;
  stake: number;
  total: number;
  status: "started" | "settled" | "void";
  players: { username: string; payout: number }[];
}

export interface Leg {
  selectionId: string;
  label: string;
  marketTitle: string;
  probability: number;
  result?: "won" | "lost";
}

export interface BetView {
  id: number;
  tableId: number;
  username: string;
  legs: Leg[];
  stake: number;
  payout: number;
  status: BetRow["status"];
  createdAt: string;
  settledAt: string | null;
}

export interface ChallengeView {
  id: number;
  kind: ChallengeKind;
  tableId: number | null;
  season: string | null;
  challenger: string;
  opponent: string;
  selectionId: string;
  label: string;
  marketTitle: string;
  stake: number;
  status: ChallengeRow["status"];
  winner: string | null;
  createdAt: string;
  settledAt: string | null;
  /** The game that settled a duel. */
  gameId: string | null;
}

export interface TableView {
  id: number;
  createdAt: string;
  createdBy: string;
  locksAt: string;
  locked: boolean;
  status: TableRow["status"];
  gameId: string | null;
  channelId: string | null;
  lockAnnounced: boolean;
  /** Identity ids of the players, in board order. */
  playerIds: string[];
  board: Board;
  bets: BetView[];
  challenges: ChallengeView[];
  pots: PotView[];
}

const lineupKey = (ids: string[]) => [...ids].sort().join("|");

export function betView(r: BetRow): BetView {
  return {
    id: r.id,
    tableId: r.table_id,
    username: r.username,
    legs: JSON.parse(r.legs) as Leg[],
    stake: r.stake,
    payout: r.payout,
    status: r.status,
    createdAt: r.created_at,
    settledAt: r.settled_at,
  };
}

export function challengeView(r: ChallengeRow): ChallengeView {
  return {
    id: r.id,
    kind: r.kind,
    tableId: r.table_id,
    season: r.season,
    challenger: r.challenger,
    opponent: r.opponent,
    selectionId: r.selection_id,
    label: r.label,
    marketTitle: r.market_title,
    stake: r.stake,
    status: r.status,
    winner: r.winner,
    createdAt: r.created_at,
    settledAt: r.settled_at,
    gameId: r.game_id,
  };
}

/**
 * Move each market's prices toward where the money went. With no bets the
 * board is unchanged; `fairProbability` keeps the model's original price.
 */
export function moveLines(board: Board, bets: BetView[]): Board {
  const staked = new Map<string, number>();
  for (const b of bets) {
    if (b.status === "void") continue;
    for (const l of b.legs) staked.set(l.selectionId, (staked.get(l.selectionId) ?? 0) + b.stake / b.legs.length);
  }
  return {
    ...board,
    markets: board.markets.map((m) => {
      const total = m.selections.reduce((s, x) => s + (staked.get(x.id) ?? 0), 0);
      if (!total) return m;
      return {
        ...m,
        selections: m.selections.map((x) => {
          const fair = x.fairProbability ?? x.probability;
          const moved = (fair * LIQUIDITY + (staked.get(x.id) ?? 0)) / (LIQUIDITY + total);
          return { ...x, fairProbability: fair, probability: round3(clamp(moved)) };
        }),
      };
    }),
  };
}

/** Pots on started games: a table's, a bettor's, or everyone's. Newest first. */
export async function potsWhere(filter: { tableId?: number; username?: string } = {}, limit = -1): Promise<PotView[]> {
  const { results } = await db()
    .prepare(
      `SELECT l.id, l.table_id, l.stake, l.status, p.username, p.payout
         FROM (SELECT * FROM lobbies WHERE stake > 0 AND table_id IS NOT NULL
                  AND (?1 IS NULL OR table_id = ?1)
                  AND (?2 IS NULL OR id IN (SELECT lobby_id FROM lobby_players WHERE username = ?2 AND state = 'joined'))
                ORDER BY id DESC LIMIT ?3) l
         JOIN lobby_players p ON p.lobby_id = l.id AND p.state = 'joined' AND p.username IS NOT NULL
        ORDER BY l.id DESC, p.rowid`,
    )
    .bind(filter.tableId ?? null, filter.username ?? null, limit)
    .all<{ id: number; table_id: number; stake: number; status: PotView["status"]; username: string; payout: number }>();
  const pots = new Map<number, PotView>();
  for (const r of results) {
    if (!pots.has(r.id)) pots.set(r.id, { lobbyId: r.id, tableId: r.table_id, stake: r.stake, total: 0, status: r.status, players: [] });
    const pot = pots.get(r.id)!;
    pot.total += r.stake;
    pot.players.push({ username: r.username, payout: r.payout });
  }
  return [...pots.values()];
}

async function tableView(t: TableRow): Promise<TableView> {
  const [{ results: bets }, { results: challenges }, pots] = await Promise.all([
    db().prepare("SELECT * FROM bets WHERE table_id = ? ORDER BY created_at").bind(t.id).all<BetRow>(),
    db().prepare("SELECT * FROM challenges WHERE table_id = ? ORDER BY id").bind(t.id).all<ChallengeRow>(),
    potsWhere({ tableId: t.id }),
  ]);
  const snapshot = JSON.parse(t.board) as Snapshot;
  const views = bets.map(betView);
  return {
    id: t.id,
    createdAt: t.created_at,
    createdBy: t.created_by,
    locksAt: t.locks_at,
    locked: t.status !== "open" || t.locks_at <= now(),
    status: t.status,
    gameId: t.game_id,
    channelId: t.channel_id,
    lockAnnounced: !!t.lock_announced,
    playerIds: snapshot.playerIds,
    board: moveLines(snapshot.board, views),
    bets: views,
    challenges: challenges.map(challengeView),
    pots,
  };
}

/** A bettor's balance without creating them: new bettors read as the starting balance. */
export async function balanceOf(username: string): Promise<number> {
  const row = await db().prepare("SELECT balance FROM bettors WHERE username = ?").bind(username).first<{ balance: number }>();
  return row?.balance ?? START_BALANCE;
}

/** A bettor's bankroll, creating it on first use. */
export async function bankroll(username: string): Promise<number> {
  await db()
    .prepare("INSERT OR IGNORE INTO bettors (username, balance, created_at) VALUES (?, ?, ?)")
    .bind(username, START_BALANCE, now())
    .run();
  return balanceOf(username);
}

/** Take `stake` seeds from a bettor, or explain why not. Returns the new balance. */
export async function debit(username: string, stake: number) {
  if (!Number.isInteger(stake) || stake < 1) throw new BetError("Stake must be a whole number of seeds, at least 1");
  const balance = await bankroll(username);
  if (stake > balance) throw new BetError(`You only have ${balance} seeds`);
  const res = await db()
    .prepare("UPDATE bettors SET balance = balance - ? WHERE username = ? AND balance >= ?")
    .bind(stake, username, stake)
    .run();
  if (!res.meta.changes) throw new BetError("Not enough seeds");
  return balance - stake;
}

export const credit = (username: string, amount: number) =>
  db().prepare("UPDATE bettors SET balance = balance + ? WHERE username = ?").bind(amount, username);

/** A challenge nobody answered within a day is called off. */
const CHALLENGE_PENDING_HOURS = 24;
/** An accepted duel with no game together this long is called off. */
const DUEL_ACCEPTED_DAYS = 7;

/** Call off duels and futures challenges that went nowhere, refunding the stakes. */
async function expireStaleChallenges() {
  const at = now();
  const pendingCutoff = new Date(Date.now() - CHALLENGE_PENDING_HOURS * 3600_000).toISOString();
  const duelCutoff = new Date(Date.now() - DUEL_ACCEPTED_DAYS * 86400_000).toISOString();
  const { results } = await db()
    .prepare(
      `SELECT * FROM challenges WHERE kind != 'table' AND (
         (status = 'pending' AND created_at < ?1) OR (kind = 'duel' AND status = 'accepted' AND accepted_at < ?2))`,
    )
    .bind(pendingCutoff, duelCutoff)
    .all<ChallengeRow>();
  for (const c of results) {
    const res = await db()
      .prepare("UPDATE challenges SET status = 'void', settled_at = ? WHERE id = ? AND status = ?")
      .bind(at, c.id, c.status)
      .run();
    if (!res.meta.changes) continue;
    const refunds = [credit(c.challenger, c.stake)];
    if (c.status === "accepted") refunds.push(credit(c.opponent, c.stake));
    await db().batch(refunds);
  }
}

/**
 * Give everyone in a lobby their stake back, if it's still in `status`. Batch
 * it with the update that moves the lobby on, so it can only happen once.
 */
export const refundLobby = (id: number, status: LobbyRow["status"]) =>
  db()
    .prepare(
      `UPDATE bettors SET balance = balance + (SELECT stake FROM lobbies WHERE id = ?1)
        WHERE EXISTS (SELECT 1 FROM lobbies WHERE id = ?1 AND status = ?2)
          AND username IN (SELECT username FROM lobby_players WHERE lobby_id = ?1 AND state = 'joined' AND username IS NOT NULL)`,
    )
    .bind(id, status);

/** A start that died before its table opened counts as abandoned this long after the lobby's deadline. */
const START_GRACE_MINUTES = 5;

/** Close lobbies nobody started in time, refunding the stakes. */
async function expireLobbies() {
  const at = now();
  const abandoned = new Date(Date.now() - START_GRACE_MINUTES * 60_000).toISOString();
  const { results } = await db()
    .prepare(
      `SELECT id, status FROM lobbies WHERE (status = 'open' AND expires_at <= ?)
          OR (status = 'started' AND table_id IS NULL AND expires_at <= ?)`,
    )
    .bind(at, abandoned)
    .all<{ id: number; status: LobbyRow["status"] }>();
  for (const { id, status } of results) {
    await db().batch([
      refundLobby(id, status),
      db()
        .prepare("UPDATE lobbies SET status = 'expired', settled_at = ?, closed_announced = 0 WHERE id = ? AND status = ?")
        .bind(at, id, status),
    ]);
  }
}

/** Void tables that never got a game, refunding their bets, pots and challenges. */
export async function expireStaleTables() {
  await expireLobbies();
  await expireStaleChallenges();
  const cutoff = new Date(Date.now() - EXPIRE_HOURS * 3600_000).toISOString();
  const { results } = await db()
    .prepare("SELECT id FROM bet_tables WHERE status = 'open' AND created_at < ?")
    .bind(cutoff)
    .all<{ id: number }>();
  for (const { id } of results) {
    const at = now();
    const { results: lobbies } = await db()
      .prepare("SELECT id FROM lobbies WHERE table_id = ? AND status = 'started'")
      .bind(id)
      .all<{ id: number }>();
    await db().batch([
      ...lobbies.flatMap((l) => [
        refundLobby(l.id, "started"),
        db().prepare("UPDATE lobbies SET status = 'void', settled_at = ? WHERE id = ? AND status = 'started'").bind(at, l.id),
      ]),
      db().prepare(
        `UPDATE bettors SET balance = balance + COALESCE((SELECT SUM(stake) FROM bets WHERE bets.table_id = ? AND bets.status = 'open' AND bets.username = bettors.username), 0)`,
      ).bind(id),
      // Challengers get their stake back from pending and accepted challenges; opponents from accepted ones.
      db().prepare(
        `UPDATE bettors SET balance = balance
           + COALESCE((SELECT SUM(stake) FROM challenges c WHERE c.table_id = ?1 AND c.status IN ('pending', 'accepted') AND c.challenger = bettors.username), 0)
           + COALESCE((SELECT SUM(stake) FROM challenges c WHERE c.table_id = ?1 AND c.status = 'accepted' AND c.opponent = bettors.username), 0)`,
      ).bind(id),
      db().prepare("UPDATE bets SET status = 'void', settled_at = ? WHERE table_id = ? AND status = 'open'").bind(at, id),
      db().prepare("UPDATE challenges SET status = 'void', settled_at = ? WHERE table_id = ? AND status IN ('pending', 'accepted')").bind(at, id),
      db().prepare("UPDATE bet_tables SET status = 'void', settled_at = ? WHERE id = ?").bind(at, id),
    ]);
  }
}

/** Open a table. `channelId` is where /play ran; the bot posts there when betting closes. */
export async function openTable(
  createdBy: string,
  names: string[],
  lockMinutes = DEFAULT_LOCK_MINUTES,
  channelId: string | null = null,
): Promise<{ table: TableView; existing: boolean }> {
  await expireStaleTables();
  const unique = [...new Set(names.map((n) => n.trim().replace(/^@/, "")).filter(Boolean))];
  if (unique.length < 2) throw new BetError("A table needs at least two players");
  if (unique.length > 5) throw new BetError("Wingspan seats at most 5 players");
  const minutes = Math.min(Math.max(Math.round(lockMinutes), 1), MAX_LOCK_MINUTES);

  const [games, dir] = await Promise.all([getAllGames(), loadPlayerDirectory()]);
  const { playerIds, ...board } = buildBoard(games, dir, unique);
  const key = lineupKey(playerIds);

  // One open table per lineup: reuse it rather than splitting the bets.
  const open = await db()
    .prepare("SELECT * FROM bet_tables WHERE status = 'open' AND lineup_key = ? ORDER BY id DESC LIMIT 1")
    .bind(key)
    .first<TableRow>();
  if (open) return { table: await tableView(open), existing: true };

  const snapshot: Snapshot = { board, playerIds };
  const locksAt = new Date(Date.now() + minutes * 60_000).toISOString();
  const row = await db()
    .prepare(
      "INSERT INTO bet_tables (created_at, created_by, lineup_key, board, locks_at, channel_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING *",
    )
    .bind(now(), createdBy, key, JSON.stringify(snapshot), locksAt, channelId)
    .first<TableRow>();
  return { table: await tableView(row!), existing: false };
}

export async function getTable(id: number): Promise<TableView | null> {
  await expireStaleTables();
  const row = await db().prepare("SELECT * FROM bet_tables WHERE id = ?").bind(id).first<TableRow>();
  return row ? tableView(row) : null;
}

/** Tables still taking bets, newest first. */
export async function bettableTables(): Promise<TableView[]> {
  await expireStaleTables();
  const { results } = await db()
    .prepare("SELECT * FROM bet_tables WHERE status = 'open' AND locks_at > ? ORDER BY id DESC")
    .bind(now())
    .all<TableRow>();
  return Promise.all(results.map(tableView));
}

export async function recentTables(limit = 10): Promise<TableView[]> {
  await expireStaleTables();
  const { results } = await db().prepare("SELECT * FROM bet_tables ORDER BY id DESC LIMIT ?").bind(limit).all<TableRow>();
  return Promise.all(results.map(tableView));
}

/** Close betting now. `announced` is true when the caller posts the news itself (the bot's /lock). */
export async function lockTable(id: number, announced = false) {
  const res = await db()
    .prepare("UPDATE bet_tables SET locks_at = ?, lock_announced = ? WHERE id = ? AND status = 'open' AND locks_at > ?")
    .bind(now(), announced ? 1 : 0, id, now())
    .run();
  if (!res.meta.changes) throw new BetError("That table isn't taking bets");
}

/** Tables whose betting closed on its own timer and the bot hasn't said so yet. */
export async function unannouncedLocks(): Promise<TableView[]> {
  await expireStaleTables();
  const { results } = await db()
    .prepare("SELECT * FROM bet_tables WHERE status = 'open' AND lock_announced = 0 AND locks_at <= ? ORDER BY id")
    .bind(now())
    .all<TableRow>();
  return Promise.all(results.map(tableView));
}

export async function markLockAnnounced(id: number) {
  await db().prepare("UPDATE bet_tables SET lock_announced = 1 WHERE id = ?").bind(id).run();
}

/** The table a bet is for: the one named, or the newest taking bets. */
async function bettableTable(tableId: number | null): Promise<TableRow> {
  const row = tableId
    ? await db().prepare("SELECT * FROM bet_tables WHERE id = ?").bind(tableId).first<TableRow>()
    : await db()
        .prepare("SELECT * FROM bet_tables WHERE status = 'open' AND locks_at > ? ORDER BY id DESC LIMIT 1")
        .bind(now())
        .first<TableRow>();
  if (!row) throw new BetError(tableId ? `No table #${tableId}` : "No table is taking bets. Start a game with /play", 404);
  if (row.status !== "open" || row.locks_at <= now()) throw new BetError(`Betting on table #${row.id} is closed`);
  return row;
}

const SELF_ONLY =
  "You're playing in this game, so you can only bet on yourself: to win, your points over, your side of spreads and head-to-heads, and your 'most points' props.";

export async function placeBet(
  username: string,
  tableId: number | null,
  selectionIds: string[],
  stake: number,
): Promise<{ bet: BetView; balance: number; table: TableView }> {
  await expireStaleTables();
  const row = await bettableTable(tableId);

  const ids = [...new Set(selectionIds.filter(Boolean))];
  if (ids.length === 0) throw new BetError("Pick at least one line");
  if (ids.length > MAX_LEGS) throw new BetError(`A parlay can have at most ${MAX_LEGS} legs`);

  const table = await tableView(row); // prices include tonight's line moves
  const me = username.toLowerCase();
  const player = table.playerIds.includes(me);
  const legs: Leg[] = [];
  const markets = new Set<string>();
  for (const id of ids) {
    const market = table.board.markets.find((m) => m.selections.some((s) => s.id === id));
    const sel = market?.selections.find((s) => s.id === id);
    if (!market || !sel) throw new BetError(`Unknown line: ${id}`);
    if (markets.has(market.id)) throw new BetError(`Only one pick per market (${market.title})`);
    if (player && backs(id) !== me) throw new BetError(SELF_ONLY);
    markets.add(market.id);
    legs.push({ selectionId: sel.id, label: sel.label, marketTitle: market.title, probability: sel.probability });
  }
  const payout = Math.floor(stake * legs.reduce((x, l) => x / clamp(l.probability), 1));

  const balance = await debit(username, stake);
  const bet = await db()
    .prepare("INSERT INTO bets (table_id, username, legs, stake, payout, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *")
    .bind(row.id, username, JSON.stringify(legs), stake, payout, now())
    .first<BetRow>();
  return { bet: betView(bet!), balance, table: await tableView(row) };
}

// ---------------------------------------------------------------- challenges
// Nothing creates these any more (/play replaced them); they're here so old ones can finish.

/**
 * The opponent accepts (their stake is taken) or declines (the challenger is
 * refunded). `currentSeason` is the season in progress, for futures challenges.
 */
export async function respondToChallenge(id: number, username: string, accept: boolean, currentSeason: string): Promise<ChallengeView> {
  await expireStaleTables();
  const row = await db().prepare("SELECT * FROM challenges WHERE id = ?").bind(id).first<ChallengeRow>();
  if (!row) throw new BetError(`No challenge #${id}`, 404);
  if (row.opponent.toLowerCase() !== username.toLowerCase()) throw new BetError("That challenge isn't for you", 403);
  if (row.status !== "pending") throw new BetError(`That challenge is already ${row.status === "void" ? "called off" : row.status}`);

  if (accept && row.kind === "table") {
    const table = await db().prepare("SELECT * FROM bet_tables WHERE id = ?").bind(row.table_id).first<TableRow>();
    if (!table || table.status !== "open" || table.locks_at <= now()) throw new BetError("Betting on that game is closed");
  }
  if (accept && row.kind === "future" && row.season !== currentSeason) throw new BetError("That season is over");

  if (accept) {
    await debit(row.opponent, row.stake);
    const res = await db()
      .prepare("UPDATE challenges SET status = 'accepted', accepted_at = ? WHERE id = ? AND status = 'pending'")
      .bind(now(), id)
      .run();
    if (!res.meta.changes) {
      await credit(row.opponent, row.stake).run();
      throw new BetError("That challenge was already answered");
    }
  } else {
    const res = await db()
      .prepare("UPDATE challenges SET status = 'declined', settled_at = ? WHERE id = ? AND status = 'pending'")
      .bind(now(), id)
      .run();
    if (res.meta.changes) await credit(row.challenger, row.stake).run();
  }
  return challengeView((await db().prepare("SELECT * FROM challenges WHERE id = ?").bind(id).first<ChallengeRow>())!);
}

// ---------------------------------------------------------------- settlement

export interface SettledBet {
  username: string;
  status: "won" | "lost";
  stake: number;
  payout: number;
  legs: string[];
  probability: number; // combined price when placed
  legsWon: number;
}

export interface SettledChallenge {
  challenger: string;
  opponent: string;
  label: string;
  stake: number;
  winner: string;
}

export interface SettledPot {
  stake: number;
  total: number;
  players: string[];
  /** More than one when the top score was tied. */
  winners: { username: string; payout: number }[];
}

export interface Recap {
  biggestWinner?: { username: string; profit: number };
  longshot?: { username: string; probability: number; payout: number; legs: string[] };
  worstBeat?: { username: string; stake: number; legs: string[]; note: string };
}

export interface Settlement {
  tableId: number;
  bets: SettledBet[];
  challenges: SettledChallenge[];
  pots: SettledPot[];
  recap: Recap;
}

const settledPot = (p: PotView): SettledPot => ({
  stake: p.stake,
  total: p.total,
  players: p.players.map((x) => x.username),
  winners: p.players.filter((x) => x.payout > 0),
});

/** Split a pot between the top scorers, handing out any odd seeds one at a time. */
export function splitPot(pot: PotView, scoreOf: (username: string) => number): PotView {
  const best = Math.max(...pot.players.map((p) => scoreOf(p.username)));
  const winners = pot.players.filter((p) => scoreOf(p.username) === best);
  const share = Math.floor(pot.total / winners.length);
  const odd = pot.total % winners.length;
  return {
    ...pot,
    status: "settled",
    players: pot.players.map((p) => {
      const i = winners.indexOf(p);
      return { ...p, payout: i < 0 ? 0 : share + (i < odd ? 1 : 0) };
    }),
  };
}

/** The fun part of the settlement message. */
export function recapOf(bets: SettledBet[]): Recap {
  const recap: Recap = {};
  const net = new Map<string, number>();
  for (const b of bets) net.set(b.username, (net.get(b.username) ?? 0) + (b.status === "won" ? b.payout : 0) - b.stake);
  const best = [...net].sort((a, b) => b[1] - a[1])[0];
  if (best && best[1] > 0) recap.biggestWinner = { username: best[0], profit: best[1] };

  const longshot = bets.filter((b) => b.status === "won").sort((a, b) => a.probability - b.probability)[0];
  if (longshot && longshot.probability <= 1 / 3) {
    recap.longshot = { username: longshot.username, probability: longshot.probability, payout: longshot.payout, legs: longshot.legs };
  }

  // Worst beat: a parlay that missed by one leg, else the biggest favorite that lost.
  const lost = bets.filter((b) => b.status === "lost");
  const oneShort = lost
    .filter((b) => b.legs.length > 1 && b.legsWon === b.legs.length - 1)
    .sort((a, b) => b.payout - a.payout)[0];
  if (oneShort) {
    recap.worstBeat = { username: oneShort.username, stake: oneShort.stake, legs: oneShort.legs, note: `one leg away from ${oneShort.payout} seeds` };
  } else {
    const chalk = [...lost].sort((a, b) => b.probability - a.probability)[0];
    if (chalk && chalk.probability >= 0.6) {
      recap.worstBeat = { username: chalk.username, stake: chalk.stake, legs: chalk.legs, note: `lost at ${Math.round(chalk.probability * 100)}%` };
    }
  }
  return recap;
}

/**
 * Settle the open table matching this game's lineup, if any. Called after a
 * game is saved; returns what happened so the bot can announce it.
 */
export async function settleForGame(game: Game, dir?: PlayerDirectory): Promise<Settlement | null> {
  await expireStaleTables();
  const directory = dir ?? (await loadPlayerDirectory());
  const scored = { ...game, players: game.players.filter((p) => p.totalScore > 0) };
  const people = participants(scored, directory);
  if (people.length < 2) return null;
  const key = lineupKey(people.map((p) => p.id));

  const table = await db()
    .prepare("SELECT * FROM bet_tables WHERE status = 'open' AND lineup_key = ? AND created_at <= ? ORDER BY id DESC LIMIT 1")
    .bind(key, game.createdAt)
    .first<TableRow>();
  if (!table) return null;

  const snapshot = JSON.parse(table.board) as Snapshot;
  const names = snapshot.playerIds.map((id, i) => ({ id, name: snapshot.board.players[i]?.name ?? id }));
  gradeBoard(snapshot.board, names, game, directory);
  const results = new Map<string, Selection>();
  for (const m of snapshot.board.markets) for (const s of m.selections) results.set(s.id, s);

  const [{ results: open }, { results: challenges }, pots] = await Promise.all([
    db().prepare("SELECT * FROM bets WHERE table_id = ? AND status = 'open'").bind(table.id).all<BetRow>(),
    db().prepare("SELECT * FROM challenges WHERE table_id = ? AND status IN ('pending', 'accepted')").bind(table.id).all<ChallengeRow>(),
    potsWhere({ tableId: table.id }),
  ]);
  const settled: SettledBet[] = [];
  const settledChallenges: SettledChallenge[] = [];
  const statements = [];
  const at = now();
  for (const row of open) {
    const legs = (JSON.parse(row.legs) as Leg[]).map((l) => ({ ...l, result: results.get(l.selectionId)?.result ?? ("lost" as const) }));
    const won = legs.every((l) => l.result === "won");
    statements.push(
      db().prepare("UPDATE bets SET status = ?, legs = ?, settled_at = ? WHERE id = ?").bind(won ? "won" : "lost", JSON.stringify(legs), at, row.id),
    );
    if (won) statements.push(credit(row.username, row.payout));
    settled.push({
      username: row.username,
      status: won ? "won" : "lost",
      stake: row.stake,
      payout: row.payout,
      legs: legs.map((l) => l.label),
      probability: legs.reduce((p, l) => p * clamp(l.probability), 1),
      legsWon: legs.filter((l) => l.result === "won").length,
    });
  }
  for (const c of challenges) {
    if (c.status === "pending") {
      // Never accepted: refund the challenger.
      statements.push(db().prepare("UPDATE challenges SET status = 'void', settled_at = ? WHERE id = ?").bind(at, c.id));
      statements.push(credit(c.challenger, c.stake));
      continue;
    }
    const winner = results.get(c.selection_id)?.result === "won" ? c.challenger : c.opponent;
    statements.push(db().prepare("UPDATE challenges SET status = 'settled', winner = ?, settled_at = ? WHERE id = ?").bind(winner, at, c.id));
    statements.push(credit(winner, c.stake * 2));
    settledChallenges.push({ challenger: c.challenger, opponent: c.opponent, label: `${c.market_title}: ${c.label}`, stake: c.stake, winner });
  }
  const scores = new Map(people.map((p) => [p.id, p.score]));
  const settledPots = pots
    .filter((p) => p.status === "started")
    .map((p) => splitPot(p, (username) => scores.get(identityOf(username, directory).id) ?? 0));
  for (const pot of settledPots) {
    for (const p of pot.players) {
      if (!p.payout) continue;
      statements.push(credit(p.username, p.payout));
      statements.push(
        db().prepare("UPDATE lobby_players SET payout = ? WHERE lobby_id = ? AND username = ?").bind(p.payout, pot.lobbyId, p.username),
      );
    }
  }
  statements.push(
    db().prepare("UPDATE lobbies SET status = 'settled', settled_at = ? WHERE table_id = ? AND status = 'started'").bind(at, table.id),
  );
  statements.push(
    db()
      .prepare("UPDATE bet_tables SET status = 'settled', game_id = ?, settled_at = ?, board = ?, settle_announced = 0 WHERE id = ?")
      .bind(game.id, at, JSON.stringify(snapshot), table.id),
  );
  await db().batch(statements);
  return { tableId: table.id, bets: settled, challenges: settledChallenges, pots: settledPots.map(settledPot), recap: recapOf(settled) };
}

/** Rebuild a settled table's results from the database. */
export async function settlementOf(tableId: number): Promise<Settlement> {
  const [{ results: bets }, { results: challenges }, pots] = await Promise.all([
    db().prepare("SELECT * FROM bets WHERE table_id = ? AND status IN ('won', 'lost') ORDER BY id").bind(tableId).all<BetRow>(),
    db().prepare("SELECT * FROM challenges WHERE table_id = ? AND status = 'settled' ORDER BY id").bind(tableId).all<ChallengeRow>(),
    potsWhere({ tableId }),
  ]);
  const settled: SettledBet[] = bets.map((row) => {
    const legs = JSON.parse(row.legs) as Leg[];
    return {
      username: row.username,
      status: row.status as "won" | "lost",
      stake: row.stake,
      payout: row.payout,
      legs: legs.map((l) => l.label),
      probability: legs.reduce((p, l) => p * clamp(l.probability), 1),
      legsWon: legs.filter((l) => l.result === "won").length,
    };
  });
  return {
    tableId,
    bets: settled,
    challenges: challenges.map((c) => ({
      challenger: c.challenger,
      opponent: c.opponent,
      label: `${c.market_title}: ${c.label}`,
      stake: c.stake,
      winner: c.winner ?? c.opponent,
    })),
    pots: pots.filter((p) => p.status === "settled").map(settledPot),
    recap: recapOf(settled),
  };
}

/**
 * Settled tables whose results nobody has posted yet. The bot replies to its
 * own uploads, so give it a minute before treating one as unannounced.
 */
export async function unannouncedSettlements(): Promise<(Settlement & { channelId: string | null; names: string })[]> {
  const cutoff = new Date(Date.now() - 60_000).toISOString();
  const { results } = await db()
    .prepare("SELECT * FROM bet_tables WHERE status = 'settled' AND settle_announced = 0 AND settled_at < ? ORDER BY id")
    .bind(cutoff)
    .all<TableRow>();
  return Promise.all(
    results.map(async (t) => ({
      ...(await settlementOf(t.id)),
      channelId: t.channel_id,
      names: (JSON.parse(t.board) as Snapshot).board.players.map((p) => p.name).join(" vs "),
    })),
  );
}

export async function markSettlementAnnounced(id: number) {
  await db().prepare("UPDATE bet_tables SET settle_announced = 1 WHERE id = ?").bind(id).run();
}

/** Top a broke bettor back up to BAILOUT_BALANCE, at most once a day. */
export async function bailout(username: string): Promise<number> {
  const balance = await bankroll(username);
  if (balance >= BAILOUT_BALANCE) throw new BetError(`You still have ${balance} seeds. Bailouts are for under ${BAILOUT_BALANCE}.`);
  const pending = await db()
    .prepare(
      `SELECT (SELECT COUNT(*) FROM bets WHERE username = ?1 AND status = 'open')
            + (SELECT COUNT(*) FROM future_bets WHERE username = ?1 AND status = 'open')
            + (SELECT COUNT(*) FROM challenges WHERE (challenger = ?1 OR opponent = ?1) AND status IN ('pending', 'accepted'))
            + (SELECT COUNT(*) FROM lobby_players p JOIN lobbies l ON l.id = p.lobby_id
                WHERE p.username = ?1 AND p.state = 'joined' AND l.stake > 0 AND l.status IN ('open', 'started')) AS n`,
    )
    .bind(username)
    .first<{ n: number }>();
  if (pending?.n) throw new BetError("Wait until your open bets settle");
  const since = new Date(Date.now() - BAILOUT_COOLDOWN_HOURS * 3600_000).toISOString();
  const res = await db()
    .prepare(
      "UPDATE bettors SET balance = ?, last_bailout = ?, bailouts = bailouts + 1 WHERE username = ? AND (last_bailout IS NULL OR last_bailout < ?)",
    )
    .bind(BAILOUT_BALANCE, now(), username, since)
    .run();
  if (!res.meta.changes) throw new BetError("One bailout per day");
  return BAILOUT_BALANCE;
}

export async function betsFor(username: string, limit = 10): Promise<BetView[]> {
  const { results } = await db()
    .prepare("SELECT * FROM bets WHERE username = ? ORDER BY id DESC LIMIT ?")
    .bind(username, limit)
    .all<BetRow>();
  return results.map(betView);
}

/** Duels and futures challenges that are waiting on something, for one bettor or everyone. */
export async function openChallenges(username?: string): Promise<ChallengeView[]> {
  const { results } = await db()
    .prepare(
      `SELECT * FROM challenges WHERE kind != 'table' AND status IN ('pending', 'accepted')
         ${username ? "AND (challenger = ?1 OR opponent = ?1)" : ""} ORDER BY id DESC LIMIT 50`,
    )
    .bind(...(username ? [username.toLowerCase()] : []))
    .all<ChallengeRow>();
  return results.map(challengeView);
}

export async function challengesFor(username: string, limit = 10): Promise<ChallengeView[]> {
  const { results } = await db()
    .prepare("SELECT * FROM challenges WHERE challenger = ?1 OR opponent = ?1 ORDER BY id DESC LIMIT ?2")
    .bind(username.toLowerCase(), limit)
    .all<ChallengeRow>();
  return results.map(challengeView);
}
