/**
 * Wingspan Wrapped: a player's year in review, computed from that year's games.
 * Pure functions over Game[] so the whole group can be ranked in one pass.
 */
import type { Game, ScoreBreakdown } from "@/types/wingspan";
import type { PlayerDirectory } from "@/lib/players";

export const CATEGORIES: (keyof ScoreBreakdown)[] = [
  "birds", "bonus", "endOfRound", "eggs", "cachedFood", "tuckedCards", "nectar", "duetTokens",
];

export const CATEGORY_LABELS: Record<keyof ScoreBreakdown, string> = {
  birds: "Birds", bonus: "Bonus cards", endOfRound: "Round goals", eggs: "Eggs",
  cachedFood: "Cached food", tuckedCards: "Tucked cards", nectar: "Nectar", duetTokens: "Duet tokens",
};

// The playstyle each category's over-performance suggests.
const ARCHETYPES: Record<keyof ScoreBreakdown, { title: string; blurb: string }> = {
  birds: { title: "The Aviary", blurb: "Big, beautiful birds carry your scores." },
  bonus: { title: "The Strategist", blurb: "You play to your bonus cards and it shows." },
  endOfRound: { title: "Goal Getter", blurb: "Round goals are your bread and butter." },
  eggs: { title: "Egg Farmer", blurb: "Nests full, scoresheet fuller." },
  cachedFood: { title: "The Hoarder", blurb: "Every seed and fish gets stashed for points." },
  tuckedCards: { title: "Tuck Machine", blurb: "Flocking birds love you, and so does your score." },
  nectar: { title: "Nectar Baron", blurb: "You dominate the nectar majorities." },
  duetTokens: { title: "Duet Diva", blurb: "Duet map tokens are your secret weapon." },
};

const MIN_GAMES_FOR_RANK = 5;
const MIN_SHARED_FOR_RIVAL = 3;

export interface WrappedGameRef {
  id: string;
  playedAt: string;
  score: number;
  opponents: { name: string; score: number }[];
  won: boolean;
}

export interface WrappedRival {
  name: string;
  sharedGames: number;
  wins: number; // this player's wins against them
  losses: number;
}

export interface WrappedSummary {
  id: string;
  name: string;
  wingspanNames: string[];
  year: number;
  gamesPlayed: number;
  wins: number;
  winRate: number;
  averageScore: number;
  totalPoints: number;
  categoryTotals: ScoreBreakdown;
  categoryAverages: ScoreBreakdown;
  groupCategoryAverages: ScoreBreakdown;
  signatureCategory: keyof ScoreBreakdown;
  signatureLift: number; // how far above the group average, e.g. 0.32 = +32%
  archetype: { title: string; blurb: string };
  bestGame: WrappedGameRef;
  worstGame: WrappedGameRef;
  closestWin: (WrappedGameRef & { margin: number }) | null;
  biggestWin: (WrappedGameRef & { margin: number }) | null;
  bestCategoryGame: { category: keyof ScoreBreakdown; points: number; gameId: string; playedAt: string };
  longestWinStreak: number;
  nemesis: WrappedRival | null;
  favoriteVictim: WrappedRival | null;
  flockMate: WrappedRival | null;
  monthly: { month: number; games: number; averageScore: number | null }[];
  busiestMonth: { month: number; games: number };
  favoriteWeekday: { day: number; games: number };
  ranks: { averageScore: number | null; wins: number | null; players: number };
}

interface Entry {
  game: Game;
  playedAt: Date;
  me: { name: string; score: number; scores: ScoreBreakdown; isWinner: boolean };
  others: { id: string; name: string; score: number; isWinner: boolean }[];
}

export function identityOf(name: string, dir: PlayerDirectory): { id: string; label: string } {
  const identity = dir.resolvePlayerIdentity(name);
  return { id: identity.discordUsername?.toLowerCase() ?? name.toLowerCase(), label: identity.discordUsername ?? name };
}

/**
 * The year's games, without player rows that were never scored (total 0 with
 * no breakdown: a failed parse waiting for manual entry).
 */
export function gamesInYear(games: Game[], year: number): Game[] {
  return games
    .filter((g) => new Date(g.playedAt).getUTCFullYear() === year)
    .map((g) => ({ ...g, players: g.players.filter((p) => p.totalScore > 0) }))
    .filter((g) => g.players.length > 0);
}

/** One row per player who played in the year, with what the picker needs. */
export function wrappedPlayers(games: Game[], dir: PlayerDirectory) {
  const players = new Map<string, { id: string; name: string; gamesPlayed: number; wins: number }>();
  for (const game of games) {
    const seen = new Set<string>();
    for (const p of game.players) {
      const who = identityOf(p.playerName, dir);
      if (seen.has(who.id)) continue;
      seen.add(who.id);
      const row = players.get(who.id) ?? { id: who.id, name: who.label, gamesPlayed: 0, wins: 0 };
      row.gamesPlayed += 1;
      if (p.isWinner) row.wins += 1;
      players.set(who.id, row);
    }
  }
  return [...players.values()].sort((a, b) => b.gamesPlayed - a.gamesPlayed);
}

function emptyBreakdown(): ScoreBreakdown {
  return { birds: 0, bonus: 0, endOfRound: 0, eggs: 0, cachedFood: 0, tuckedCards: 0, nectar: 0, duetTokens: 0 };
}

function entriesFor(id: string, games: Game[], dir: PlayerDirectory): Entry[] {
  const entries: Entry[] = [];
  for (const game of games) {
    const mine = game.players.filter((p) => identityOf(p.playerName, dir).id === id);
    if (mine.length === 0) continue;
    // If one person appears twice under two aliases, count their higher score.
    const me = mine.reduce((a, b) => (b.totalScore > a.totalScore ? b : a));
    const others = new Map<string, Entry["others"][number]>();
    for (const p of game.players) {
      const who = identityOf(p.playerName, dir);
      if (who.id === id) continue;
      const prev = others.get(who.id);
      if (!prev || p.totalScore > prev.score) {
        others.set(who.id, { id: who.id, name: who.label, score: p.totalScore, isWinner: p.isWinner });
      }
    }
    entries.push({
      game,
      playedAt: new Date(game.playedAt),
      me: { name: me.playerName, score: me.totalScore, scores: me.scores, isWinner: me.isWinner },
      others: [...others.values()],
    });
  }
  return entries.sort((a, b) => a.playedAt.getTime() - b.playedAt.getTime());
}

function ref(e: Entry): WrappedGameRef {
  return {
    id: e.game.id,
    playedAt: e.game.playedAt,
    score: e.me.score,
    opponents: e.others.map((o) => ({ name: o.name, score: o.score })).sort((a, b) => b.score - a.score),
    won: e.me.isWinner,
  };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function buildWrapped(
  name: string,
  year: number,
  yearGames: Game[],
  dir: PlayerDirectory,
): WrappedSummary | null {
  const who = identityOf(name, dir);
  const entries = entriesFor(who.id, yearGames, dir);
  if (entries.length === 0) return null;

  const gamesPlayed = entries.length;
  const wins = entries.filter((e) => e.me.isWinner).length;
  const totalPoints = entries.reduce((s, e) => s + e.me.score, 0);

  const categoryTotals = emptyBreakdown();
  for (const e of entries) for (const c of CATEGORIES) categoryTotals[c] += e.me.scores[c] || 0;
  const categoryAverages = emptyBreakdown();
  for (const c of CATEGORIES) categoryAverages[c] = round1(categoryTotals[c] / gamesPlayed);

  // Group averages per player-game, for "signature" category and comparisons.
  const groupTotals = emptyBreakdown();
  let groupRows = 0;
  for (const g of yearGames) for (const p of g.players) {
    groupRows += 1;
    for (const c of CATEGORIES) groupTotals[c] += p.scores[c] || 0;
  }
  const groupCategoryAverages = emptyBreakdown();
  for (const c of CATEGORIES) groupCategoryAverages[c] = round1(groupRows ? groupTotals[c] / groupRows : 0);

  // Signature: the category most above the group average (ignore near-empty ones).
  let signatureCategory: keyof ScoreBreakdown = "birds";
  let signatureLift = -Infinity;
  for (const c of CATEGORIES) {
    const base = groupTotals[c] / Math.max(groupRows, 1);
    if (base < 1) continue;
    const lift = categoryTotals[c] / gamesPlayed / base - 1;
    if (lift > signatureLift) { signatureLift = lift; signatureCategory = c; }
  }

  const byScore = [...entries].sort((a, b) => b.me.score - a.me.score);
  // Outright wins only (ties have no margin).
  const margins = entries
    .filter((e) => e.me.isWinner && e.others.length > 0)
    .map((e) => ({ e, margin: e.me.score - Math.max(...e.others.map((o) => o.score)) }))
    .filter((m) => m.margin > 0);
  const closest = margins.length ? margins.reduce((a, b) => (b.margin < a.margin ? b : a)) : null;
  const biggest = margins.length ? margins.reduce((a, b) => (b.margin > a.margin ? b : a)) : null;

  // Standout single-category performance. Birds always lead in raw points, so
  // judge each category against its own group average.
  const groupAvg = (c: keyof ScoreBreakdown) => Math.max(groupTotals[c] / Math.max(groupRows, 1), 1);
  let bestCategoryGame = { category: "birds" as keyof ScoreBreakdown, points: 0, gameId: entries[0].game.id, playedAt: entries[0].game.playedAt };
  let bestRatio = -1;
  for (const e of entries) for (const c of CATEGORIES) {
    const points = e.me.scores[c] || 0;
    const ratio = points / groupAvg(c);
    if (ratio > bestRatio) {
      bestRatio = ratio;
      bestCategoryGame = { category: c, points, gameId: e.game.id, playedAt: e.game.playedAt };
    }
  }

  let longestWinStreak = 0;
  let streak = 0;
  for (const e of entries) {
    streak = e.me.isWinner ? streak + 1 : 0;
    longestWinStreak = Math.max(longestWinStreak, streak);
  }

  const rivals = new Map<string, WrappedRival>();
  for (const e of entries) for (const o of e.others) {
    const r = rivals.get(o.id) ?? { name: o.name, sharedGames: 0, wins: 0, losses: 0 };
    r.sharedGames += 1;
    if (e.me.score > o.score) r.wins += 1;
    else if (o.score > e.me.score) r.losses += 1;
    rivals.set(o.id, r);
  }
  const rivalList = [...rivals.values()];
  const eligible = rivalList.filter((r) => r.sharedGames >= MIN_SHARED_FOR_RIVAL);
  // Ranked by net head-to-head record, so a long rivalry outweighs a 3-1 fluke.
  const net = (r: WrappedRival) => r.wins - r.losses;
  const nemesis = eligible.filter((r) => net(r) < 0).sort((a, b) => net(a) - net(b))[0] ?? null;
  const favoriteVictim = eligible.filter((r) => net(r) > 0).sort((a, b) => net(b) - net(a))[0] ?? null;
  const flockMate = [...rivalList].sort((a, b) => b.sharedGames - a.sharedGames)[0] ?? null;

  const monthly = Array.from({ length: 12 }, (_, month) => {
    const inMonth = entries.filter((e) => e.playedAt.getUTCMonth() === month);
    return {
      month,
      games: inMonth.length,
      averageScore: inMonth.length ? Math.round(inMonth.reduce((s, e) => s + e.me.score, 0) / inMonth.length) : null,
    };
  });
  const busiest = monthly.reduce((a, b) => (b.games > a.games ? b : a));
  const weekdays = Array.from({ length: 7 }, (_, day) => ({
    day,
    games: entries.filter((e) => e.playedAt.getUTCDay() === day).length,
  }));
  const favoriteWeekday = weekdays.reduce((a, b) => (b.games > a.games ? b : a));

  // Ranks among everyone with enough games this year.
  const everyone = wrappedPlayers(yearGames, dir).filter((p) => p.gamesPlayed >= MIN_GAMES_FOR_RANK);
  const avgById = new Map<string, number>();
  for (const p of everyone) {
    const es = entriesFor(p.id, yearGames, dir);
    avgById.set(p.id, es.reduce((s, e) => s + e.me.score, 0) / es.length);
  }
  const eligibleForRank = gamesPlayed >= MIN_GAMES_FOR_RANK;
  const myAvg = totalPoints / gamesPlayed;
  const ranks = {
    averageScore: eligibleForRank ? 1 + [...avgById.values()].filter((a) => a > myAvg).length : null,
    wins: eligibleForRank ? 1 + everyone.filter((p) => p.wins > wins).length : null,
    players: everyone.length,
  };

  const identity = dir.resolvePlayerIdentity(name);
  return {
    id: who.id,
    name: who.label,
    wingspanNames: identity.wingspanNames,
    year,
    gamesPlayed,
    wins,
    winRate: Math.round((wins / gamesPlayed) * 100),
    averageScore: Math.round(myAvg),
    totalPoints,
    categoryTotals,
    categoryAverages,
    groupCategoryAverages,
    signatureCategory,
    signatureLift: round1(signatureLift),
    archetype: ARCHETYPES[signatureCategory],
    bestGame: ref(byScore[0]),
    worstGame: ref(byScore[byScore.length - 1]),
    closestWin: closest ? { ...ref(closest.e), margin: closest.margin } : null,
    biggestWin: biggest ? { ...ref(biggest.e), margin: biggest.margin } : null,
    bestCategoryGame,
    longestWinStreak,
    nemesis,
    favoriteVictim,
    flockMate,
    monthly,
    busiestMonth: { month: busiest.month, games: busiest.games },
    favoriteWeekday,
    ranks,
  };
}
