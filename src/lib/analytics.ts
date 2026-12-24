/**
 * Shared building blocks for ratings, records, head-to-head and Wrapped.
 * Everything works on a player's identity (Discord username when registered,
 * otherwise the lowercased Wingspan name) so aliases count as one person.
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

export function identityOf(name: string, dir: PlayerDirectory): { id: string; label: string } {
  const identity = dir.resolvePlayerIdentity(name);
  return { id: identity.discordUsername?.toLowerCase() ?? name.toLowerCase(), label: identity.discordUsername ?? name };
}

/** A player row counts once it has a score: total 0 means a failed parse waiting for manual entry. */
export const isScored = (p: Game["players"][number]) => p.totalScore > 0;

/** Games with unscored rows dropped, oldest first (upload time breaks same-day ties). */
export function scoredGames(games: Game[]): Game[] {
  return games
    .map((g) => ({ ...g, players: g.players.filter(isScored) }))
    .filter((g) => g.players.length > 0)
    .sort((a, b) => a.playedAt.localeCompare(b.playedAt) || a.createdAt.localeCompare(b.createdAt));
}

export interface Participant {
  id: string;
  name: string;
  score: number;
  scores: ScoreBreakdown;
  isWinner: boolean;
}

/** One entry per person in a game (if someone appears under two aliases, keep their higher score). */
export function participants(game: Game, dir: PlayerDirectory): Participant[] {
  const byId = new Map<string, Participant>();
  for (const p of game.players) {
    const who = identityOf(p.playerName, dir);
    const prev = byId.get(who.id);
    if (!prev || p.totalScore > prev.score) {
      byId.set(who.id, { id: who.id, name: who.label, score: p.totalScore, scores: p.scores, isWinner: p.isWinner });
    }
  }
  return [...byId.values()];
}

/** Percentile with linear interpolation; `sorted` must be ascending. */
export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return Math.round((sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo)) * 10) / 10;
}

export function spreadOf(scores: number[]) {
  const sorted = [...scores].sort((a, b) => a - b);
  const mean = sorted.reduce((s, x) => s + x, 0) / Math.max(sorted.length, 1);
  const variance = sorted.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(sorted.length, 1);
  return {
    min: sorted[0] ?? 0,
    p25: percentile(sorted, 0.25),
    median: percentile(sorted, 0.5),
    p75: percentile(sorted, 0.75),
    max: sorted[sorted.length - 1] ?? 0,
    mean: Math.round(mean * 10) / 10,
    stdDev: Math.round(Math.sqrt(variance) * 10) / 10,
  };
}
