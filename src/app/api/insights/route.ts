import { NextRequest, NextResponse } from "next/server";
import { getAllGames } from "@/lib/db";
import { loadPlayerDirectory } from "@/lib/players";
import { scoredGames } from "@/lib/analytics";
import { computeRatings } from "@/lib/ratings";
import { formTable } from "@/lib/records";

const MIN_GAMES_FOR_SPREAD = 20; // fewer games make "steadiest" mostly luck

// GET /api/insights?year=2026 - Calendar of game nights and each player's score spread
export async function GET(request: NextRequest) {
  try {
    const year = Number(request.nextUrl.searchParams.get("year")) || new Date().getUTCFullYear();
    const [games, dir] = await Promise.all([getAllGames(), loadPlayerDirectory()]);

    const calendar: Record<string, number> = {};
    for (const g of games) {
      const day = g.playedAt.slice(0, 10);
      if (day.startsWith(String(year))) calendar[day] = (calendar[day] ?? 0) + 1;
    }
    const years = [...new Set(games.map((g) => Number(g.playedAt.slice(0, 4))))].sort((a, b) => b - a);

    const ratings = computeRatings(games, dir).players;
    const spread = [...formTable(scoredGames(games), dir).entries()]
      .map(([id, f]) => ({ id, name: ratings.get(id)?.name ?? id, games: ratings.get(id)?.games ?? 0, ...f.spread }))
      .filter((p) => p.games >= MIN_GAMES_FOR_SPREAD)
      .sort((a, b) => b.median - a.median);

    return NextResponse.json({ year, years, calendar, spread });
  } catch (error) {
    console.error("Error building insights:", error);
    return NextResponse.json({ error: "Failed to load insights" }, { status: 500 });
  }
}
