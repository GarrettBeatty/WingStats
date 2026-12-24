/**
 * Personal records, streaks, recent form and score distribution.
 */
import type { Game, ScoreBreakdown } from "@/types/wingspan";
import type { PlayerDirectory } from "@/lib/players";
import { CATEGORIES, participants, scoredGames, spreadOf } from "@/lib/analytics";

export interface TimelineEntry {
  gameId: string;
  playedAt: string;
  score: number;
  scores: ScoreBreakdown;
  won: boolean;
  margin: number | null; // vs best opponent; null in solo games
}

export interface Streak {
  kind: "W" | "L";
  length: number;
}

export interface GameRecord {
  points: number;
  gameId: string;
  playedAt: string;
}

export interface PlayerRecords {
  form: ("W" | "L")[]; // newest first
  currentStreak: Streak | null;
  longestWinStreak: number;
  longestLossStreak: number;
  bestGame: GameRecord | null;
  bestByCategory: Partial<Record<keyof ScoreBreakdown, GameRecord>>;
  biggestWin: GameRecord | null; // points = margin
  histogram: { from: number; to: number; games: number }[];
  spread: ReturnType<typeof spreadOf>;
}

/** Every scored game a person played, oldest first. */
export function timelineFor(id: string, games: Game[], dir: PlayerDirectory): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  for (const game of scoredGames(games)) {
    const people = participants(game, dir);
    const me = people.find((p) => p.id === id);
    if (!me) continue;
    const others = people.filter((p) => p.id !== id);
    out.push({
      gameId: game.id,
      playedAt: game.playedAt,
      score: me.score,
      scores: me.scores,
      won: me.isWinner,
      margin: others.length ? me.score - Math.max(...others.map((o) => o.score)) : null,
    });
  }
  return out;
}

function streaks(timeline: TimelineEntry[]) {
  let longestWin = 0;
  let longestLoss = 0;
  let run: Streak | null = null;
  for (const e of timeline) {
    const kind = e.won ? "W" : "L";
    run = run && run.kind === kind ? { kind, length: run.length + 1 } : { kind, length: 1 };
    if (kind === "W") longestWin = Math.max(longestWin, run.length);
    else longestLoss = Math.max(longestLoss, run.length);
  }
  return { current: run, longestWin, longestLoss };
}

export function formOf(timeline: TimelineEntry[], n: number): ("W" | "L")[] {
  return timeline.slice(-n).reverse().map((e) => (e.won ? "W" : "L"));
}

export function recordsFor(timeline: TimelineEntry[]): PlayerRecords {
  const s = streaks(timeline);
  const ref = (e: TimelineEntry, points: number): GameRecord => ({ points, gameId: e.gameId, playedAt: e.playedAt });

  let bestGame: GameRecord | null = null;
  let biggestWin: GameRecord | null = null;
  const bestByCategory: PlayerRecords["bestByCategory"] = {};
  for (const e of timeline) {
    if (!bestGame || e.score > bestGame.points) bestGame = ref(e, e.score);
    if (e.won && e.margin !== null && e.margin > 0 && (!biggestWin || e.margin > biggestWin.points)) biggestWin = ref(e, e.margin);
    for (const c of CATEGORIES) {
      const v = e.scores[c] || 0;
      if (v > 0 && (!bestByCategory[c] || v > bestByCategory[c]!.points)) bestByCategory[c] = ref(e, v);
    }
  }

  const scores = timeline.map((e) => e.score);
  const histogram: PlayerRecords["histogram"] = [];
  if (scores.length) {
    const lo = Math.floor(Math.min(...scores) / 10) * 10;
    const hi = Math.floor(Math.max(...scores) / 10) * 10;
    for (let from = lo; from <= hi; from += 10) {
      histogram.push({ from, to: from + 9, games: scores.filter((x) => x >= from && x <= from + 9).length });
    }
  }

  return {
    form: formOf(timeline, 10),
    currentStreak: s.current,
    longestWinStreak: s.longestWin,
    longestLossStreak: s.longestLoss,
    bestGame,
    bestByCategory,
    biggestWin,
    histogram,
    spread: spreadOf(scores),
  };
}

/** Recent form and current streak for everyone, for the leaderboard. */
export function formTable(games: Game[], dir: PlayerDirectory) {
  const byId = new Map<string, TimelineEntry[]>();
  for (const game of scoredGames(games)) {
    const people = participants(game, dir);
    for (const me of people) {
      const others = people.filter((p) => p.id !== me.id);
      const list = byId.get(me.id) ?? [];
      list.push({
        gameId: game.id, playedAt: game.playedAt, score: me.score, scores: me.scores, won: me.isWinner,
        margin: others.length ? me.score - Math.max(...others.map((o) => o.score)) : null,
      });
      byId.set(me.id, list);
    }
  }
  const out = new Map<string, { form: ("W" | "L")[]; currentStreak: Streak | null; spread: ReturnType<typeof spreadOf> }>();
  for (const [id, timeline] of byId) {
    out.set(id, { form: formOf(timeline, 5), currentStreak: streaks(timeline).current, spread: spreadOf(timeline.map((e) => e.score)) });
  }
  return out;
}
