import { NextResponse } from "next/server";
import { getAllGames } from "@/lib/db";
import { loadPlayerDirectory } from "@/lib/players";
import { computeRatings, ratingTable } from "@/lib/ratings";
import { formTable } from "@/lib/records";
import { CATEGORIES, scoredGames } from "@/lib/analytics";
import type { ScoreBreakdown } from "@/types/wingspan";

// GET /api/ratings - Elo rating, recent form and streak for every player
export async function GET() {
  try {
    const [games, dir] = await Promise.all([getAllGames(), loadPlayerDirectory()]);
    const ratings = computeRatings(games, dir);
    const form = formTable(games, dir);
    // History is per-game and large; the player API serves it for one player at a time.
    const players = ratingTable(ratings).map(({ id, name, rating, peak, games, provisional }) => ({
      id, name, rating, peak, games, provisional,
      form: form.get(id)?.form ?? [],
      currentStreak: form.get(id)?.currentStreak ?? null,
    }));
    // Per-game category averages over every scored row, for "vs the group" comparisons.
    const rows = scoredGames(games).flatMap((g) => g.players);
    const groupAverages = Object.fromEntries(
      CATEGORIES.map((c) => [c, Math.round((rows.reduce((s, p) => s + (p.scores[c] || 0), 0) / Math.max(rows.length, 1)) * 10) / 10]),
    ) as unknown as ScoreBreakdown;

    return NextResponse.json({ players, groupAverages });
  } catch (error) {
    console.error("Error computing ratings:", error);
    return NextResponse.json({ error: "Failed to compute ratings" }, { status: 500 });
  }
}
