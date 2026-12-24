/**
 * The betting board: fair-odds markets for one table of players.
 *
 * - Winner (moneyline) comes from Elo, the same as matchup odds.
 * - Everything about points (totals, spreads, props) comes from simulating
 *   the table many times, drawing each player's score from their recent form.
 * - Category props ("most eggs") resample real rows from each player's
 *   recent games, so a player's categories stay consistent with each other.
 *
 * No house edge: the odds are the model's honest probabilities.
 */
import type { Game, ScoreBreakdown } from "@/types/wingspan";
import type { PlayerDirectory } from "@/lib/players";
import { identityOf, participants, scoredGames, type Participant } from "@/lib/analytics";
import { computeRatings, START_RATING } from "@/lib/ratings";

const RECENT_GAMES = 30; // form window for score lines
const PRIOR_GAMES = 5; // new players are pulled toward the group average as if they had this many average games
const MIN_SD = 8;
const COUNT_PRIOR = 50; // rare table sizes (5 players) lean on the overall average
const SIMULATIONS = 20_000;

export interface Selection {
  id: string;
  label: string;
  probability: number; // 0..1
  /** The line for over/under and spread selections (spreads: the favorite's margin to beat). */
  line?: number;
  /** Set when the board is graded against a played game. */
  result?: "won" | "lost";
  /** On a betting table: the model's price before the money moved the line. */
  fairProbability?: number;
}

export interface Market {
  id: string;
  group: "Winner" | "Player points" | "Spreads" | "Head-to-head" | "Table" | "Props";
  title: string;
  subtitle?: string;
  selections: Selection[];
}

export interface BoardPlayer {
  name: string;
  rating: number;
  provisional: boolean;
  games: number;
  projected: number; // mean of recent form
  spread: number; // standard deviation of recent form
}

export interface Board {
  players: BoardPlayer[];
  markets: Market[];
  sameTableGames: number;
  lastSameTableGameId: string | null;
  /** Present when graded against a played game. */
  graded?: { gameId: string; playedAt: string; scores: { name: string; score: number; isWinner: boolean }[] };
}

/** Small seeded PRNG so a board doesn't shuffle on every reload. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function normal(rand: () => number) {
  const u = Math.max(rand(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/**
 * Student-t noise with unit variance: like a normal curve but with fatter
 * tails, because real Wingspan scores have more blowout games (150+) than a
 * normal curve predicts.
 */
const T_DF = 5;
function heavyTailed(rand: () => number) {
  let chi2 = 0;
  for (let i = 0; i < T_DF; i++) chi2 += normal(rand) ** 2;
  return (normal(rand) / Math.sqrt(chi2 / T_DF)) * Math.sqrt((T_DF - 2) / T_DF);
}

const half = (x: number) => Math.floor(x) + 0.5; // lines end in .5 so there are no pushes
const round3 = (p: number) => Math.round(p * 1000) / 1000;

/** American odds for a probability, e.g. 0.6 → -150, 0.25 → +300. */
export function americanOdds(p: number): string {
  const q = Math.min(Math.max(p, 0.01), 0.99);
  return q >= 0.5 ? `-${Math.round((100 * q) / (1 - q))}` : `+${Math.round((100 * (1 - q)) / q)}`;
}

export function decimalOdds(p: number): string {
  return (1 / Math.min(Math.max(p, 0.01), 0.99)).toFixed(2);
}

const PROP_CATEGORIES: { key: keyof ScoreBreakdown; label: string }[] = [
  { key: "birds", label: "Most bird points" },
  { key: "bonus", label: "Most bonus-card points" },
  { key: "endOfRound", label: "Most round-goal points" },
  { key: "eggs", label: "Most egg points" },
  { key: "tuckedCards", label: "Most tucked-card points" },
];

/** Category matchups between each pair of players. */
const H2H_CATEGORIES: { key: keyof ScoreBreakdown; label: string }[] = [
  { key: "birds", label: "bird points" },
  { key: "eggs", label: "egg points" },
];

/** "Top score in a category" over/unders, e.g. the best bonus-card score at the table. */
const TOP_CATEGORIES: { key: keyof ScoreBreakdown; id: string; title: string }[] = [
  { key: "bonus", id: "top-bonus", title: "Best bonus-card score" },
  { key: "endOfRound", id: "top-rounds", title: "Best round-goal score" },
];

/**
 * The player a selection is rooting for, or null when it's about the whole
 * table. Players at a table may only bet on lines that back themselves, so
 * nobody can profit from playing badly on purpose.
 */
export function backs(selectionId: string): string | null {
  const [kind, ...rest] = selectionId.split(":");
  switch (kind) {
    case "winner":
      return rest[0];
    case "total":
      return rest[1] === "over" ? rest[0] : null;
    case "spread":
      return rest[2] === "fav" ? rest[0] : rest[1];
    case "most":
      return rest[1];
    case "h2h":
      return rest[3] === "a" ? rest[1] : rest[2];
    default:
      return null;
  }
}

/**
 * The bot's "lock of the night": the line it's most confident in, ignoring
 * near-certainties that aren't worth betting.
 */
export function lockOfTheNight(board: Board): { market: Market; selection: Selection } | null {
  let best: { market: Market; selection: Selection } | null = null;
  for (const market of board.markets) {
    if (market.group === "Winner") continue;
    for (const selection of market.selections) {
      if (selection.probability < 0.6 || selection.probability > 0.85) continue;
      if (!best || selection.probability > best.selection.probability) best = { market, selection };
    }
  }
  return best;
}

/**
 * Build the board for `names`. When grading a played game, only games before
 * it are used, so the board shows the lines as they stood beforehand.
 */
export function buildBoard(
  allGames: Game[],
  dir: PlayerDirectory,
  names: string[],
  grade?: { game: Game },
): Board & { playerIds: string[] } {
  const ordered = scoredGames(allGames);
  const cutoff = grade ? ordered.findIndex((g) => g.id === grade.game.id) : -1;
  const history = cutoff >= 0 ? ordered.slice(0, cutoff) : ordered;

  const seen = new Set<string>();
  const lineup = names.map((n) => identityOf(n, dir)).filter((p) => !seen.has(p.id) && seen.add(p.id));

  // Recent rows per player, newest last, with the table size each was played at.
  type Row = Participant & { tableSize: number };
  const rows = new Map<string, Row[]>(lineup.map((p) => [p.id, []]));
  const everyone: Row[] = [];
  for (const g of history) {
    const people = participants(g, dir);
    for (const p of people) {
      const row = { ...p, tableSize: people.length };
      everyone.push(row);
      rows.get(p.id)?.push(row);
    }
  }
  const groupMean = everyone.reduce((s, p) => s + p.score, 0) / Math.max(everyone.length, 1);

  // Bigger tables mean more competition for birds and food, so scores depend on
  // table size (2 players average ~123, 3 players ~113 here). Measure each
  // player's form relative to the average at the size they played, then
  // project it to tonight's size.
  const bySize = new Map<number, { sum: number; n: number }>();
  for (const r of everyone) {
    const b = bySize.get(r.tableSize) ?? { sum: 0, n: 0 };
    b.sum += r.score;
    b.n++;
    bySize.set(r.tableSize, b);
  }
  const sizeMean = (size: number) => {
    const b = bySize.get(size) ?? { sum: 0, n: 0 };
    return (b.sum + COUNT_PRIOR * groupMean) / (b.n + COUNT_PRIOR);
  };
  const relative = (r: Row) => r.score - sizeMean(r.tableSize);
  const groupSd = Math.sqrt(everyone.reduce((s, r) => s + relative(r) ** 2, 0) / Math.max(everyone.length, 1));
  const tonight = sizeMean(lineup.length);

  const ratings = computeRatings(history, dir).players;

  const players: (BoardPlayer & { id: string; recent: Participant[] })[] = lineup.map((p) => {
    const recent = rows.get(p.id)!.slice(-RECENT_GAMES);
    const n = recent.length;
    const form = n ? recent.reduce((s, r) => s + relative(r), 0) / n : 0; // points above a typical player
    const sd = n > 1 ? Math.sqrt(recent.reduce((s, r) => s + (relative(r) - form) ** 2, 0) / (n - 1)) : groupSd;
    const r = ratings.get(p.id);
    return {
      id: p.id,
      name: r?.name ?? p.label,
      rating: r?.rating ?? START_RATING,
      provisional: r?.provisional ?? true,
      games: r?.games ?? 0,
      projected: Math.round((tonight + (n * form) / (n + PRIOR_GAMES)) * 10) / 10,
      spread: Math.round(Math.max(sd, MIN_SD) * 10) / 10,
      recent: recent.length ? recent : everyone.slice(-RECENT_GAMES * 3),
    };
  });

  // ---- Simulate the table ----
  const rand = mulberry32(hash(players.map((p) => p.id).sort().join("|") + "|" + (grade?.game.id ?? history.length)));
  const k = players.length;
  const sims: number[][] = Array.from({ length: SIMULATIONS }, () =>
    players.map((p) => p.projected + p.spread * heavyTailed(rand)),
  );
  // Category props: each simulated game draws one real game per player, so a
  // player's categories stay consistent with each other.
  const categoryWins = PROP_CATEGORIES.map(() => new Array(k).fill(0));
  const pairs: [number, number][] = [];
  for (let i = 0; i < k; i++) for (let j = i + 1; j < k; j++) pairs.push([i, j]);
  const h2hWins = H2H_CATEGORIES.map(() => pairs.map(() => 0)); // first player strictly ahead
  const topDraws = TOP_CATEGORIES.map(() => new Array<number>(SIMULATIONS));
  for (let s = 0; s < SIMULATIONS; s++) {
    const drawn = players.map((p) => p.recent[Math.floor(rand() * p.recent.length)].scores);
    PROP_CATEGORIES.forEach((c, ci) => {
      const draws = drawn.map((d) => d[c.key] || 0);
      const best = Math.max(...draws);
      const winners = draws.map((d, i) => (d === best ? i : -1)).filter((i) => i >= 0);
      winners.forEach((i) => (categoryWins[ci][i] += 1 / winners.length));
    });
    H2H_CATEGORIES.forEach((c, ci) => {
      pairs.forEach(([a, b], pi) => {
        if ((drawn[a][c.key] || 0) > (drawn[b][c.key] || 0)) h2hWins[ci][pi]++;
      });
    });
    TOP_CATEGORIES.forEach((c, ci) => {
      topDraws[ci][s] = Math.max(...drawn.map((d) => d[c.key] || 0));
    });
  }
  const share = (pred: (scores: number[]) => boolean) => round3(sims.filter(pred).length / SIMULATIONS);
  const median = (values: number[]) => {
    const v = [...values].sort((a, b) => a - b);
    return v[Math.floor(v.length / 2)];
  };

  const markets: Market[] = [];

  // Winner: Elo, as on the matchup page.
  const strength = players.map((p) => 10 ** (p.rating / 400));
  const totalStrength = strength.reduce((s, x) => s + x, 0);
  markets.push({
    id: "winner",
    group: "Winner",
    title: "To win the game",
    subtitle: "From ratings",
    selections: players.map((p, i) => ({ id: `winner:${p.id}`, label: p.name, probability: round3(strength[i] / totalStrength) })),
  });

  // Player points over/under.
  players.forEach((p, i) => {
    const line = half(median(sims.map((s) => s[i])));
    const over = share((s) => s[i] > line);
    markets.push({
      id: `total:${p.id}`,
      group: "Player points",
      title: `${p.name} total points`,
      subtitle: `Projected ${p.projected} ± ${p.spread}`,
      selections: [
        { id: `total:${p.id}:over`, label: `Over ${line}`, probability: over, line },
        { id: `total:${p.id}:under`, label: `Under ${line}`, probability: round3(1 - over), line },
      ],
    });
  });

  // Spreads: the projected top scorer against each other player.
  const fav = players.reduce((best, p, i) => (p.projected > players[best].projected ? i : best), 0);
  players.forEach((dog, j) => {
    if (j === fav) return;
    const f = players[fav];
    const line = half(median(sims.map((s) => s[fav] - s[j]))); // favorite must win by more than this
    const covers = share((s) => s[fav] - s[j] > line);
    const shown = line >= 0 ? line : -line;
    markets.push({
      id: `spread:${f.id}:${dog.id}`,
      group: "Spreads",
      title: `${f.name} vs ${dog.name}`,
      subtitle: "Points margin",
      selections: [
        { id: `spread:${f.id}:${dog.id}:fav`, label: `${f.name} ${line >= 0 ? "−" : "+"}${shown}`, probability: covers, line },
        { id: `spread:${f.id}:${dog.id}:dog`, label: `${dog.name} ${line >= 0 ? "+" : "−"}${shown}`, probability: round3(1 - covers), line },
      ],
    });
  });

  // Table markets.
  const tableLine = half(median(sims.map((s) => s.reduce((a, b) => a + b, 0))));
  const tableOver = share((s) => s.reduce((a, b) => a + b, 0) > tableLine);
  markets.push({
    id: "table-total",
    group: "Table",
    title: "Table total points",
    subtitle: "Everyone's points combined",
    selections: [
      { id: "table-total:over", label: `Over ${tableLine}`, probability: tableOver, line: tableLine },
      { id: "table-total:under", label: `Under ${tableLine}`, probability: round3(1 - tableOver), line: tableLine },
    ],
  });
  const topLine = half(median(sims.map((s) => Math.max(...s))));
  const topOver = share((s) => Math.max(...s) > topLine);
  markets.push({
    id: "top-score",
    group: "Table",
    title: "Winning score",
    selections: [
      { id: "top-score:over", label: `Over ${topLine}`, probability: topOver, line: topLine },
      { id: "top-score:under", label: `Under ${topLine}`, probability: round3(1 - topOver), line: topLine },
    ],
  });
  const marginOf = (s: number[]) => {
    const sorted = [...s].sort((a, b) => b - a);
    return sorted[0] - sorted[1];
  };
  const marginLine = half(median(sims.map(marginOf)));
  const marginOver = share((s) => marginOf(s) > marginLine);
  markets.push({
    id: "margin",
    group: "Table",
    title: "Winning margin",
    subtitle: "Winner's points minus second place",
    selections: [
      { id: "margin:over", label: `Over ${marginLine}`, probability: marginOver, line: marginLine },
      { id: "margin:under", label: `Under ${marginLine}`, probability: round3(1 - marginOver), line: marginLine },
    ],
  });

  // Props.
  const yesNo = (id: string, title: string, p: number, subtitle?: string): Market => ({
    id,
    group: "Props",
    title,
    subtitle,
    selections: [
      { id: `${id}:yes`, label: "Yes", probability: p },
      { id: `${id}:no`, label: "No", probability: round3(1 - p) },
    ],
  });
  markets.push(yesNo("any-150", "Anyone scores 150+", share((s) => Math.max(...s) >= 150)));
  markets.push(yesNo("last-100", "Last place breaks 100", share((s) => Math.min(...s) >= 100)));
  markets.push(yesNo("photo-finish", "Photo finish: won by 3 or fewer", share((s) => marginOf(s) <= 3)));
  PROP_CATEGORIES.forEach((c, ci) => {
    markets.push({
      id: `most:${c.key}`,
      group: "Props",
      title: c.label,
      subtitle: "Ties split",
      selections: players.map((p, i) => ({
        id: `most:${c.key}:${p.id}`,
        label: p.name,
        probability: round3(categoryWins[ci][i] / SIMULATIONS),
      })),
    });
  });

  TOP_CATEGORIES.forEach((c, ci) => {
    const values = topDraws[ci];
    const line = half(median(values));
    const over = round3(values.filter((v) => v > line).length / SIMULATIONS);
    markets.push({
      id: c.id,
      group: "Props",
      title: c.title,
      subtitle: "Highest at the table",
      selections: [
        { id: `${c.id}:over`, label: `Over ${line}`, probability: over, line },
        { id: `${c.id}:under`, label: `Under ${line}`, probability: round3(1 - over), line },
      ],
    });
  });

  // Head-to-head category matchups. The second player wins ties.
  H2H_CATEGORIES.forEach((c, ci) => {
    pairs.forEach(([a, b], pi) => {
      const pa = players[a];
      const pb = players[b];
      const p = round3(h2hWins[ci][pi] / SIMULATIONS);
      markets.push({
        id: `h2h:${c.key}:${pa.id}:${pb.id}`,
        group: "Head-to-head",
        title: `${pa.name} vs ${pb.name}: more ${c.label}`,
        subtitle: `${pb.name} wins ties`,
        selections: [
          { id: `h2h:${c.key}:${pa.id}:${pb.id}:a`, label: pa.name, probability: p },
          { id: `h2h:${c.key}:${pa.id}:${pb.id}:b`, label: pb.name, probability: round3(1 - p) },
        ],
      });
    });
  });

  // How often this exact table has met, and its latest game (for grading).
  const ids = new Set(players.map((p) => p.id));
  let sameTableGames = 0;
  let lastSameTableGameId: string | null = null;
  for (const g of history) {
    const people = participants(g, dir);
    if (people.length === ids.size && people.every((p) => ids.has(p.id))) {
      sameTableGames++;
      lastSameTableGameId = g.id;
    }
  }

  const board: Board & { playerIds: string[] } = {
    playerIds: players.map((p) => p.id),
    players: players.map(({ name, rating, provisional, games, projected, spread }) => ({
      name, rating, provisional, games, projected, spread,
    })),
    markets,
    sameTableGames,
    lastSameTableGameId,
  };

  // Multi-way markets list the favorite first, like a real book.
  for (const m of markets) {
    if (m.selections.length > 2) m.selections.sort((x, y) => y.probability - x.probability);
  }

  if (grade) gradeBoard(board, players, grade.game, dir);
  return board;
}

/** Settle every selection on `board` against a played game. `players` are the board's players, in order, with identity ids. */
export function gradeBoard(board: Board, players: { id: string; name: string }[], game: Game, dir: PlayerDirectory) {
  const people = participants({ ...game, players: game.players.filter((p) => p.totalScore > 0) }, dir);
  const byId = new Map(people.map((p) => [p.id, p]));
  const score = (id: string) => byId.get(id)?.score ?? 0;
  const totals = players.map((p) => score(p.id));
  const sorted = [...totals].sort((a, b) => b - a);
  const margin = sorted[0] - (sorted[1] ?? 0);
  const outcome = (sel: Selection): boolean => {
    const line = sel.line ?? 0;
    const [kind, ...rest] = sel.id.split(":");
    switch (kind) {
      case "winner":
        return !!byId.get(rest[0])?.isWinner;
      case "total": {
        const v = score(rest[0]);
        return rest[1] === "over" ? v > line : v < line;
      }
      case "spread": {
        const [favId, dogId, side] = rest;
        const diff = score(favId) - score(dogId);
        return side === "fav" ? diff > line : diff < line;
      }
      case "table-total": {
        const v = totals.reduce((a, b) => a + b, 0);
        return rest[0] === "over" ? v > line : v < line;
      }
      case "top-score":
        return rest[0] === "over" ? sorted[0] > line : sorted[0] < line;
      case "margin":
        return rest[0] === "over" ? margin > line : margin < line;
      case "any-150":
        return (sorted[0] >= 150) === (rest[0] === "yes");
      case "last-100":
        return (sorted[sorted.length - 1] >= 100) === (rest[0] === "yes");
      case "photo-finish":
        return (margin <= 3) === (rest[0] === "yes");
      case "top-bonus":
      case "top-rounds": {
        const key = kind === "top-bonus" ? "bonus" : "endOfRound";
        const best = Math.max(...players.map((p) => byId.get(p.id)?.scores[key] || 0));
        return rest[0] === "over" ? best > line : best < line;
      }
      case "h2h": {
        const [cat, aId, bId, side] = rest as [keyof ScoreBreakdown, string, string, string];
        const a = byId.get(aId)?.scores[cat] || 0;
        const b = byId.get(bId)?.scores[cat] || 0;
        return side === "a" ? a > b : a <= b;
      }
      case "most": {
        const [cat, id] = rest as [keyof ScoreBreakdown, string];
        const vals = players.map((p) => byId.get(p.id)?.scores[cat] || 0);
        const best = Math.max(...vals);
        return (byId.get(id)?.scores[cat] || 0) === best;
      }
      default:
        return false;
    }
  };

  for (const m of board.markets) {
    for (const sel of m.selections) sel.result = outcome(sel) ? "won" : "lost";
  }
  board.graded = {
    gameId: game.id,
    playedAt: game.playedAt,
    scores: players.map((p) => ({ name: byId.get(p.id)?.name ?? p.name, score: score(p.id), isWinner: !!byId.get(p.id)?.isWinner })),
  };
}
