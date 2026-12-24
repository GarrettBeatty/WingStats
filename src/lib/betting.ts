/**
 * Play-money betting on the sportsbook board.
 *
 * Flow: someone opens a table for tonight's lineup (the board's markets are
 * frozen then), people bet seeds until the table locks, and the first game
 * uploaded with exactly that lineup settles every bet. Tables that never get
 * a game are voided after EXPIRE_HOURS and their stakes refunded.
 */
import { env } from "cloudflare:workers";
import type { Game } from "@/types/wingspan";
import { getAllGames } from "@/lib/db";
import { loadPlayerDirectory, type PlayerDirectory } from "@/lib/players";
import { participants } from "@/lib/analytics";
import { buildBoard, gradeBoard, type Board, type Selection } from "@/lib/board";

export const START_BALANCE = 1000;
export const BAILOUT_BALANCE = 100;
export const DEFAULT_LOCK_MINUTES = 10;
export const MAX_LOCK_MINUTES = 120;
export const MAX_LEGS = 4;
const EXPIRE_HOURS = 12;
const BAILOUT_COOLDOWN_HOURS = 24;

const db = () => env.DB;
const now = () => new Date().toISOString();
const clamp = (p: number) => Math.min(Math.max(p, 0.01), 0.99);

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

interface BetRow {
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
  board: Board;
  bets: BetView[];
}

const lineupKey = (ids: string[]) => [...ids].sort().join("|");

function betView(r: BetRow): BetView {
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

async function tableView(t: TableRow): Promise<TableView> {
  const { results } = await db().prepare("SELECT * FROM bets WHERE table_id = ? ORDER BY created_at").bind(t.id).all<BetRow>();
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
    board: (JSON.parse(t.board) as Snapshot).board,
    bets: results.map(betView),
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
  const row = await db().prepare("SELECT balance FROM bettors WHERE username = ?").bind(username).first<{ balance: number }>();
  return row?.balance ?? START_BALANCE;
}

/** Void tables that never got a game, refunding their open bets. */
export async function expireStaleTables() {
  const cutoff = new Date(Date.now() - EXPIRE_HOURS * 3600_000).toISOString();
  const { results } = await db()
    .prepare("SELECT id FROM bet_tables WHERE status = 'open' AND created_at < ?")
    .bind(cutoff)
    .all<{ id: number }>();
  for (const { id } of results) {
    await db().batch([
      db().prepare(
        `UPDATE bettors SET balance = balance + COALESCE((SELECT SUM(stake) FROM bets WHERE bets.table_id = ? AND bets.status = 'open' AND bets.username = bettors.username), 0)`,
      ).bind(id),
      db().prepare("UPDATE bets SET status = 'void', settled_at = ? WHERE table_id = ? AND status = 'open'").bind(now(), id),
      db().prepare("UPDATE bet_tables SET status = 'void', settled_at = ? WHERE id = ?").bind(now(), id),
    ]);
  }
}

/** Open a table. `channelId` is where /startgame ran; the bot posts there when betting closes. */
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
  const createdAt = now();
  const locksAt = new Date(Date.now() + minutes * 60_000).toISOString();
  const row = await db()
    .prepare(
      "INSERT INTO bet_tables (created_at, created_by, lineup_key, board, locks_at, channel_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING *",
    )
    .bind(createdAt, createdBy, key, JSON.stringify(snapshot), locksAt, channelId)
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

export async function placeBet(username: string, tableId: number | null, selectionIds: string[], stake: number): Promise<{ bet: BetView; balance: number; table: TableView }> {
  await expireStaleTables();
  const row = tableId
    ? await db().prepare("SELECT * FROM bet_tables WHERE id = ?").bind(tableId).first<TableRow>()
    : await db()
        .prepare("SELECT * FROM bet_tables WHERE status = 'open' AND locks_at > ? ORDER BY id DESC LIMIT 1")
        .bind(now())
        .first<TableRow>();
  if (!row) throw new BetError(tableId ? `No table #${tableId}` : "No table is taking bets. Start one with /startgame", 404);
  if (row.status !== "open" || row.locks_at <= now()) throw new BetError(`Betting on table #${row.id} is closed`);

  const ids = [...new Set(selectionIds.filter(Boolean))];
  if (ids.length === 0) throw new BetError("Pick at least one line");
  if (ids.length > MAX_LEGS) throw new BetError(`A parlay can have at most ${MAX_LEGS} legs`);
  if (!Number.isInteger(stake) || stake < 1) throw new BetError("Stake must be a whole number of seeds, at least 1");

  const { board } = JSON.parse(row.board) as Snapshot;
  const legs: Leg[] = [];
  const markets = new Set<string>();
  for (const id of ids) {
    const market = board.markets.find((m) => m.selections.some((s) => s.id === id));
    const sel = market?.selections.find((s) => s.id === id);
    if (!market || !sel) throw new BetError(`Unknown line: ${id}`);
    if (markets.has(market.id)) throw new BetError(`Only one pick per market (${market.title})`);
    markets.add(market.id);
    legs.push({ selectionId: sel.id, label: sel.label, marketTitle: market.title, probability: sel.probability });
  }
  const payout = Math.floor(stake * legs.reduce((x, l) => x / clamp(l.probability), 1));

  const balance = await bankroll(username);
  if (stake > balance) throw new BetError(`You only have ${balance} seeds`);
  const debit = await db()
    .prepare("UPDATE bettors SET balance = balance - ? WHERE username = ? AND balance >= ?")
    .bind(stake, username, stake)
    .run();
  if (!debit.meta.changes) throw new BetError("Not enough seeds");
  const bet = await db()
    .prepare("INSERT INTO bets (table_id, username, legs, stake, payout, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *")
    .bind(row.id, username, JSON.stringify(legs), stake, payout, now())
    .first<BetRow>();
  return { bet: betView(bet!), balance: balance - stake, table: await tableView(row) };
}

export interface SettledBet {
  username: string;
  status: "won" | "lost";
  stake: number;
  payout: number;
  legs: string[];
}

/**
 * Settle the open table matching this game's lineup, if any. Called after a
 * game is saved; returns what happened so the bot can announce it.
 */
export async function settleForGame(game: Game, dir?: PlayerDirectory): Promise<{ tableId: number; bets: SettledBet[] } | null> {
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

  const { results: open } = await db().prepare("SELECT * FROM bets WHERE table_id = ? AND status = 'open'").bind(table.id).all<BetRow>();
  const settled: SettledBet[] = [];
  const statements = [];
  const at = now();
  for (const row of open) {
    const legs = (JSON.parse(row.legs) as Leg[]).map((l) => ({ ...l, result: results.get(l.selectionId)?.result ?? "lost" }));
    const won = legs.every((l) => l.result === "won");
    statements.push(
      db().prepare("UPDATE bets SET status = ?, legs = ?, settled_at = ? WHERE id = ?").bind(won ? "won" : "lost", JSON.stringify(legs), at, row.id),
    );
    if (won) statements.push(db().prepare("UPDATE bettors SET balance = balance + ? WHERE username = ?").bind(row.payout, row.username));
    settled.push({ username: row.username, status: won ? "won" : "lost", stake: row.stake, payout: row.payout, legs: legs.map((l) => l.label) });
  }
  statements.push(
    db()
      .prepare("UPDATE bet_tables SET status = 'settled', game_id = ?, settled_at = ?, board = ? WHERE id = ?")
      .bind(game.id, at, JSON.stringify(snapshot), table.id),
  );
  await db().batch(statements);
  return { tableId: table.id, bets: settled };
}

/** Top a broke bettor back up to BAILOUT_BALANCE, at most once a day. */
export async function bailout(username: string): Promise<number> {
  const balance = await bankroll(username);
  if (balance >= BAILOUT_BALANCE) throw new BetError(`You still have ${balance} seeds. Bailouts are for under ${BAILOUT_BALANCE}.`);
  const pending = await db()
    .prepare("SELECT COUNT(*) AS n FROM bets WHERE username = ? AND status = 'open'")
    .bind(username)
    .first<{ n: number }>();
  if (pending?.n) throw new BetError("Wait until your open bets settle");
  const since = new Date(Date.now() - BAILOUT_COOLDOWN_HOURS * 3600_000).toISOString();
  const res = await db()
    .prepare("UPDATE bettors SET balance = ?, last_bailout = ? WHERE username = ? AND (last_bailout IS NULL OR last_bailout < ?)")
    .bind(BAILOUT_BALANCE, now(), username, since)
    .run();
  if (!res.meta.changes) throw new BetError("One bailout per day");
  return BAILOUT_BALANCE;
}

export interface BettorStanding {
  username: string;
  balance: number;
  bets: number;
  won: number;
  lost: number;
  open: number;
  biggestWin: number;
}

export async function standings(): Promise<BettorStanding[]> {
  const { results } = await db()
    .prepare(
      `SELECT b.username, b.balance,
              COUNT(x.id) AS bets,
              SUM(x.status = 'won') AS won,
              SUM(x.status = 'lost') AS lost,
              SUM(x.status = 'open') AS open,
              COALESCE(MAX(CASE WHEN x.status = 'won' THEN x.payout - x.stake END), 0) AS biggestWin
         FROM bettors b LEFT JOIN bets x ON x.username = b.username
        GROUP BY b.username
        ORDER BY b.balance DESC`,
    )
    .all<BettorStanding>();
  return results.map((r) => ({ ...r, won: r.won ?? 0, lost: r.lost ?? 0, open: r.open ?? 0 }));
}

export async function betsFor(username: string, limit = 10): Promise<BetView[]> {
  const { results } = await db()
    .prepare("SELECT * FROM bets WHERE username = ? ORDER BY id DESC LIMIT ?")
    .bind(username, limit)
    .all<BetRow>();
  return results.map(betView);
}
