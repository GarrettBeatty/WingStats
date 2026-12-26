/**
 * Monthly seed seasons and season futures.
 *
 * A season is a calendar month in Eastern time. The first betting request of
 * a new month settles last month's futures, records the final standings and
 * champion, and resets every bankroll to START_BALANCE.
 *
 * Futures are month-long markets (top rating at month's end, most games,
 * most wins). Their prices come from simulating the rest of the month from
 * each player's recent pace, and a bet locks in the price when it's placed.
 */
import type { Game } from "@/types/wingspan";
import { getAllGames } from "@/lib/db";
import { loadPlayerDirectory, type PlayerDirectory } from "@/lib/players";
import { participants, scoredGames } from "@/lib/analytics";
import { computeRatings } from "@/lib/ratings";
import type { Selection } from "@/lib/board";
import { BetError, START_BALANCE, clamp, credit, db, debit, expireStaleTables, now, type ChallengeRow } from "@/lib/betting";

const TIME_ZONE = "America/New_York";
const DAY = 86_400_000;
const PACE_DAYS = 60; // recent window for games-per-day and win rate
const SIMULATIONS = 4000;
const MAX_FUTURE_CHOICES = 8;

// ------------------------------------------------------------------ dates

/** The season (YYYY-MM, Eastern time) a moment falls in. */
export function seasonOf(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit" }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get("year")}-${get("month")}`;
}

/** Midnight Eastern on the first of a month, as a Date. */
function monthStart(year: number, month: number): Date {
  // Eastern is UTC-5 or UTC-4; pick the one that lands on local midnight.
  for (const offset of [5, 4]) {
    const d = new Date(Date.UTC(year, month - 1, 1, offset));
    const hour = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, hour: "numeric", hourCycle: "h23" }).format(d);
    if (Number(hour) === 0) return d;
  }
  return new Date(Date.UTC(year, month - 1, 1, 5));
}

export function seasonBounds(season: string): { start: Date; end: Date } {
  const [y, m] = season.split("-").map(Number);
  return { start: monthStart(y, m), end: m === 12 ? monthStart(y + 1, 1) : monthStart(y, m + 1) };
}

export function seasonLabel(season: string): string {
  const [y, m] = season.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

// ------------------------------------------------------------------ futures

export interface FutureMarket {
  id: string;
  title: string;
  subtitle: string;
  selections: Selection[];
}

type MarketKind = "top-rating" | "most-games" | "most-wins";

const MARKET_TITLES: Record<MarketKind, { title: string; subtitle: string }> = {
  "top-rating": { title: "Top rating at month's end", subtitle: "Highest rating among established players" },
  "most-games": { title: "Most games this month", subtitle: "Ties all win" },
  "most-wins": { title: "Most wins this month", subtitle: "Ties all win" },
};

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function poisson(rand: () => number, mean: number) {
  if (mean <= 0) return 0;
  if (mean > 30) return Math.max(0, Math.round(mean + Math.sqrt(mean) * gaussian(rand)));
  const limit = Math.exp(-mean);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rand();
  } while (p > limit);
  return k - 1;
}

function gaussian(rand: () => number) {
  return Math.sqrt(-2 * Math.log(Math.max(rand(), 1e-12))) * Math.cos(2 * Math.PI * rand());
}

/** Who leads a month: the ids with the top value (ties all count). */
function leaders(values: Map<string, number>): Set<string> {
  const best = Math.max(...values.values());
  return new Set([...values].filter(([, v]) => v === best).map(([id]) => id));
}

interface MonthTally {
  games: Map<string, number>;
  wins: Map<string, number>;
}

function tally(games: Game[], dir: PlayerDirectory, from: Date, to: Date): MonthTally {
  const t: MonthTally = { games: new Map(), wins: new Map() };
  for (const g of games) {
    const at = new Date(g.playedAt);
    if (at < from || at >= to) continue;
    for (const p of participants(g, dir)) {
      t.games.set(p.id, (t.games.get(p.id) ?? 0) + 1);
      if (p.isWinner) t.wins.set(p.id, (t.wins.get(p.id) ?? 0) + 1);
    }
  }
  return t;
}

/** The futures board for the current season, priced as of now. */
export async function futuresBoard(at = new Date()): Promise<{ season: string; endsAt: string; markets: FutureMarket[] }> {
  const season = seasonOf(at);
  const { start, end } = seasonBounds(season);
  const [all, dir] = await Promise.all([getAllGames(), loadPlayerDirectory()]);
  const games = scoredGames(all).filter((g) => new Date(g.playedAt) <= at);
  const ratings = computeRatings(games, dir).players;
  const soFar = tally(games, dir, start, at);
  const recent = tally(games, dir, new Date(at.getTime() - PACE_DAYS * DAY), at);
  const remainingDays = Math.max(0, (end.getTime() - at.getTime()) / DAY);

  // How much a rating moves per game, from everyone's history.
  const deltas: number[] = [];
  for (const r of ratings.values()) {
    for (let i = 1; i < r.history.length; i++) deltas.push(r.history[i].rating - r.history[i - 1].rating);
  }
  const perGameSd = deltas.length > 10 ? Math.sqrt(deltas.reduce((s, d) => s + d * d, 0) / deltas.length) : 12;

  // Everyone who has played recently, with their pace.
  const active = [...recent.games.keys()].map((id) => {
    const r = ratings.get(id);
    const n = recent.games.get(id) ?? 0;
    return {
      id,
      name: r?.name ?? id,
      rating: r?.rating ?? 1500,
      provisional: r?.provisional ?? true,
      perDay: n / PACE_DAYS,
      winRate: ((recent.wins.get(id) ?? 0) + 0.3) / (n + 1),
      games: soFar.games.get(id) ?? 0,
      wins: soFar.wins.get(id) ?? 0,
    };
  });
  if (active.length < 2) return { season, endsAt: end.toISOString(), markets: [] };

  const rand = mulberry32(season.split("").reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), games.length >>> 0));
  const counts: Record<MarketKind, Map<string, number>> = {
    "top-rating": new Map(),
    "most-games": new Map(),
    "most-wins": new Map(),
  };
  const established = active.filter((p) => !p.provisional);
  for (let s = 0; s < SIMULATIONS; s++) {
    const simGames = new Map<string, number>();
    const simWins = new Map<string, number>();
    const simRating = new Map<string, number>();
    for (const p of active) {
      const extra = poisson(rand, p.perDay * remainingDays);
      let w = 0;
      for (let i = 0; i < extra; i++) if (rand() < p.winRate) w++;
      simGames.set(p.id, p.games + extra);
      simWins.set(p.id, p.wins + w);
      if (!p.provisional) simRating.set(p.id, p.rating + perGameSd * Math.sqrt(extra) * gaussian(rand));
    }
    const tallyWin = (kind: MarketKind, values: Map<string, number>) => {
      if (!values.size) return;
      const top = leaders(values);
      for (const id of top) counts[kind].set(id, (counts[kind].get(id) ?? 0) + 1 / top.size);
    };
    tallyWin("top-rating", simRating);
    tallyWin("most-games", simGames);
    tallyWin("most-wins", simWins);
  }

  const markets: FutureMarket[] = [];
  for (const kind of ["top-rating", "most-games", "most-wins"] as MarketKind[]) {
    const pool = kind === "top-rating" ? established : active;
    if (pool.length < 2) continue;
    const selections = pool
      .map((p) => {
        const share = (counts[kind].get(p.id) ?? 0) / SIMULATIONS;
        const detail =
          kind === "top-rating" ? `rating ${Math.round(p.rating)}` : kind === "most-games" ? `${p.games} so far` : `${p.wins} so far`;
        return {
          id: `future:${season}:${kind}:${p.id}`,
          label: p.name,
          probability: Math.round(Math.min(Math.max(share, 0.005), 0.995) * 1000) / 1000,
          detail,
        };
      })
      .sort((a, b) => b.probability - a.probability)
      // Hide no-hopers (under 1%), but always show at least two choices.
      .filter((sel, i) => i < 2 || sel.probability >= 0.01)
      .slice(0, MAX_FUTURE_CHOICES)
      .map(({ detail, ...sel }) => ({ ...sel, label: `${sel.label} (${detail})` }));
    markets.push({ id: `future:${season}:${kind}`, ...MARKET_TITLES[kind], selections });
  }
  return { season, endsAt: end.toISOString(), markets };
}

interface FutureBetRow {
  id: number;
  season: string;
  username: string;
  selection_id: string;
  label: string;
  market_title: string;
  probability: number;
  stake: number;
  payout: number;
  status: "open" | "won" | "lost";
  created_at: string;
  settled_at: string | null;
}

export interface FutureBetView {
  id: number;
  season: string;
  username: string;
  selectionId: string;
  label: string;
  marketTitle: string;
  probability: number;
  stake: number;
  payout: number;
  status: FutureBetRow["status"];
  createdAt: string;
}

const futureView = (r: FutureBetRow): FutureBetView => ({
  id: r.id,
  season: r.season,
  username: r.username,
  selectionId: r.selection_id,
  label: r.label,
  marketTitle: r.market_title,
  probability: r.probability,
  stake: r.stake,
  payout: r.payout,
  status: r.status,
  createdAt: r.created_at,
});

export async function placeFutureBet(username: string, selectionId: string, stake: number) {
  await housekeeping();
  const board = await futuresBoard();
  const [, season, kind, playerId] = selectionId.split(":");
  if (season !== board.season) throw new BetError("That season is over");
  const market = board.markets.find((m) => m.selections.some((s) => s.id === selectionId));
  const sel = market?.selections.find((s) => s.id === selectionId);
  if (!market || !sel) throw new BetError("That futures line isn't on the board right now");

  // Players in a futures market can only back themselves, same as at a table.
  const me = username.toLowerCase();
  const inMarket = market.selections.some((s) => s.id.endsWith(`:${me}`));
  if (inMarket && playerId !== me) throw new BetError(`You're in the ${MARKET_TITLES[kind as MarketKind].title.toLowerCase()} race, so you can only back yourself`);

  const payout = Math.floor(stake / clamp(sel.probability));
  const balance = await debit(username, stake);
  const row = await db()
    .prepare(
      "INSERT INTO future_bets (season, username, selection_id, label, market_title, probability, stake, payout, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *",
    )
    .bind(season, username, sel.id, sel.label, market.title, sel.probability, stake, payout, now())
    .first<FutureBetRow>();
  return { bet: futureView(row!), balance, endsAt: board.endsAt };
}

export async function futureBetsFor(username: string | null, season?: string, limit = 50): Promise<FutureBetView[]> {
  const where = [username ? "username = ?" : null, season ? "season = ?" : null].filter(Boolean).join(" AND ");
  const binds = [username, season].filter((x): x is string => !!x);
  const { results } = await db()
    .prepare(`SELECT * FROM future_bets ${where ? `WHERE ${where}` : ""} ORDER BY id DESC LIMIT ?`)
    .bind(...binds, limit)
    .all<FutureBetRow>();
  return results.map(futureView);
}

/** Settle a finished season's futures against what actually happened. */
async function settleFutures(season: string, games: Game[], dir: PlayerDirectory) {
  const { start, end } = seasonBounds(season);
  const [{ results: open }, { results: challenges }] = await Promise.all([
    db().prepare("SELECT * FROM future_bets WHERE season = ? AND status = 'open'").bind(season).all<FutureBetRow>(),
    db()
      .prepare("SELECT * FROM challenges WHERE kind = 'future' AND season = ? AND status IN ('pending', 'accepted')")
      .bind(season)
      .all<ChallengeRow>(),
  ]);
  if (!open.length && !challenges.length) return;

  const before = games.filter((g) => new Date(g.playedAt) < end);
  const month = tally(before, dir, start, end);
  const finalRatings = new Map<string, number>();
  for (const r of computeRatings(before, dir).players.values()) if (!r.provisional) finalRatings.set(r.id, r.rating);
  const winners: Record<MarketKind, Set<string>> = {
    "top-rating": finalRatings.size ? leaders(finalRatings) : new Set(),
    "most-games": month.games.size ? leaders(month.games) : new Set(),
    "most-wins": month.wins.size ? leaders(month.wins) : new Set(),
  };

  const at = now();
  const statements = [];
  for (const bet of open) {
    const [, , kind, playerId] = bet.selection_id.split(":");
    const won = winners[kind as MarketKind]?.has(playerId) ?? false;
    statements.push(db().prepare("UPDATE future_bets SET status = ?, settled_at = ? WHERE id = ?").bind(won ? "won" : "lost", at, bet.id));
    if (won) statements.push(credit(bet.username, bet.payout));
  }
  for (const c of challenges) {
    if (c.status === "pending") {
      // Never accepted: refund the challenger quietly.
      statements.push(db().prepare("UPDATE challenges SET status = 'void', settled_at = ? WHERE id = ?").bind(at, c.id));
      statements.push(credit(c.challenger, c.stake));
      continue;
    }
    const [, , kind, playerId] = c.selection_id.split(":");
    const winner = winners[kind as MarketKind]?.has(playerId) ? c.challenger : c.opponent;
    statements.push(
      db().prepare("UPDATE challenges SET status = 'settled', winner = ?, settled_at = ?, announced = 0 WHERE id = ?").bind(winner, at, c.id),
    );
    statements.push(credit(winner, c.stake * 2));
  }
  if (statements.length) await db().batch(statements);
}

// ------------------------------------------------------------------ seasons

export interface SeasonResult {
  season: string;
  label: string;
  champion: string | null;
  balance: number | null;
  standings: { username: string; balance: number }[];
  closedAt: string;
}

interface SeasonRow {
  season: string;
  champion: string | null;
  balance: number | null;
  standings: string;
  closed_at: string;
  announced: number;
}

const seasonView = (r: SeasonRow): SeasonResult => ({
  season: r.season,
  label: seasonLabel(r.season),
  champion: r.champion,
  balance: r.balance,
  standings: JSON.parse(r.standings),
  closedAt: r.closed_at,
});

/**
 * Roll over to a new season if the month has changed: settle futures, record
 * the champion, and reset bankrolls. Safe to call on every request.
 */
export async function ensureSeason(at = new Date()) {
  const current = seasonOf(at);
  const row = await db().prepare("SELECT value FROM betting_meta WHERE key = 'season'").first<{ value: string }>();
  if (!row) {
    await db().prepare("INSERT OR IGNORE INTO betting_meta (key, value) VALUES ('season', ?)").bind(current).run();
    return;
  }
  const previous = row.value;
  if (previous >= current) return;

  // Claim the rollover so two requests don't both do it.
  const claim = await db()
    .prepare("UPDATE betting_meta SET value = ? WHERE key = 'season' AND value = ?")
    .bind(current, previous)
    .run();
  if (!claim.meta.changes) return;

  const [all, dir] = await Promise.all([getAllGames(), loadPlayerDirectory()]);
  await settleFutures(previous, scoredGames(all), dir);

  // Champion: the top bankroll among people who bet during the season.
  const { start } = seasonBounds(previous);
  const since = start.toISOString();
  const { results } = await db()
    .prepare(
      `SELECT b.username, b.balance FROM bettors b
        WHERE EXISTS (SELECT 1 FROM bets x WHERE x.username = b.username AND x.created_at >= ?1)
           OR EXISTS (SELECT 1 FROM future_bets f WHERE f.username = b.username AND f.created_at >= ?1)
           OR EXISTS (SELECT 1 FROM challenges c WHERE (c.challenger = b.username OR c.opponent = b.username) AND c.created_at >= ?1)
           OR EXISTS (SELECT 1 FROM lobby_players p JOIN lobbies l ON l.id = p.lobby_id
                       WHERE p.username = b.username AND p.state = 'joined' AND l.stake > 0
                         AND l.status IN ('started', 'settled') AND l.created_at >= ?1)
        ORDER BY b.balance DESC`,
    )
    .bind(since)
    .all<{ username: string; balance: number }>();
  const champion = results[0] ?? null;
  await db().batch([
    db()
      .prepare("INSERT OR REPLACE INTO seasons (season, champion, balance, standings, closed_at) VALUES (?, ?, ?, ?, ?)")
      .bind(previous, champion?.username ?? null, champion?.balance ?? null, JSON.stringify(results), now()),
    db().prepare("UPDATE bettors SET balance = ?, last_bailout = NULL").bind(START_BALANCE),
  ]);
}

/** Everything that should happen before any betting read or write. */
export async function housekeeping() {
  await ensureSeason();
  await expireStaleTables();
}

export async function pastSeasons(): Promise<SeasonResult[]> {
  const { results } = await db().prepare("SELECT * FROM seasons ORDER BY season DESC").all<SeasonRow>();
  return results.map(seasonView);
}

/** Finished seasons the bot hasn't announced, and where to announce them. */
export async function unannouncedSeasons(): Promise<{ seasons: SeasonResult[]; channelId: string | null }> {
  await housekeeping();
  const { results } = await db().prepare("SELECT * FROM seasons WHERE announced = 0 ORDER BY season").all<SeasonRow>();
  const channel = await db()
    .prepare("SELECT channel_id FROM bet_tables WHERE channel_id IS NOT NULL ORDER BY id DESC LIMIT 1")
    .first<{ channel_id: string }>();
  return { seasons: results.map(seasonView), channelId: channel?.channel_id ?? null };
}

export async function markSeasonAnnounced(season: string) {
  await db().prepare("UPDATE seasons SET announced = 1 WHERE season = ?").bind(season).run();
}

export function currentSeason() {
  const season = seasonOf();
  return { season, label: seasonLabel(season), endsAt: seasonBounds(season).end.toISOString() };
}
