/**
 * Multiplayer Elo. Each game is scored as every pair of players playing a
 * head-to-head match (higher total wins, equal totals draw), with K split
 * across opponents so a 4-player game moves ratings about as much as a duel.
 */
import type { Game } from "@/types/wingspan";
import type { PlayerDirectory } from "@/lib/players";
import { participants, scoredGames } from "@/lib/analytics";

export const START_RATING = 1500;
const K = 32;
export const PROVISIONAL_GAMES = 10;

export interface RatingPoint {
  gameId: string;
  playedAt: string;
  rating: number;
}

export interface PlayerRating {
  id: string;
  name: string;
  rating: number;
  peak: number;
  games: number;
  provisional: boolean;
  history: RatingPoint[];
}

export interface RatingChange {
  id: string;
  name: string;
  before: number;
  after: number;
  delta: number;
}

export interface RatingsResult {
  players: Map<string, PlayerRating>;
  changesByGame: Map<string, RatingChange[]>;
}

export const expectedScore = (ra: number, rb: number) => 1 / (1 + 10 ** ((rb - ra) / 400));

export function computeRatings(games: Game[], dir: PlayerDirectory): RatingsResult {
  const players = new Map<string, PlayerRating>();
  const changesByGame = new Map<string, RatingChange[]>();

  for (const game of scoredGames(games)) {
    const people = participants(game, dir);
    if (people.length < 2) continue;

    const current = people.map((p) => {
      let r = players.get(p.id);
      if (!r) {
        r = { id: p.id, name: p.name, rating: START_RATING, peak: START_RATING, games: 0, provisional: true, history: [] };
        players.set(p.id, r);
      }
      return r.rating;
    });

    const kPerOpponent = K / (people.length - 1);
    const deltas = people.map((p, i) => {
      let d = 0;
      people.forEach((q, j) => {
        if (i === j) return;
        const actual = p.score > q.score ? 1 : p.score < q.score ? 0 : 0.5;
        d += kPerOpponent * (actual - expectedScore(current[i], current[j]));
      });
      return d;
    });

    const changes: RatingChange[] = people.map((p, i) => {
      const r = players.get(p.id)!;
      const before = r.rating;
      r.rating = before + deltas[i];
      r.peak = Math.max(r.peak, r.rating);
      r.games += 1;
      r.provisional = r.games < PROVISIONAL_GAMES;
      r.history.push({ gameId: game.id, playedAt: game.playedAt, rating: Math.round(r.rating) });
      return { id: p.id, name: p.name, before: Math.round(before), after: Math.round(r.rating), delta: Math.round(r.rating) - Math.round(before) };
    });
    changesByGame.set(game.id, changes);
  }

  for (const r of players.values()) {
    r.rating = Math.round(r.rating);
    r.peak = Math.round(r.peak);
  }
  return { players, changesByGame };
}

/** Players sorted by rating, established players first. */
export function ratingTable(result: RatingsResult): PlayerRating[] {
  return [...result.players.values()].sort(
    (a, b) => Number(a.provisional) - Number(b.provisional) || b.rating - a.rating,
  );
}
