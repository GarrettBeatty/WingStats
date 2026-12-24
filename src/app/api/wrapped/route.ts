import { NextRequest, NextResponse } from "next/server";
import { getAllGames } from "@/lib/db";
import { loadPlayerDirectory } from "@/lib/players";
import { gamesInYear, wrappedPlayers } from "@/lib/wrapped";

// GET /api/wrapped?year=2026 - Players who played that year, for the Wrapped picker
export async function GET(request: NextRequest) {
  try {
    const year = Number(request.nextUrl.searchParams.get("year")) || new Date().getUTCFullYear();
    const [games, dir] = await Promise.all([getAllGames(), loadPlayerDirectory()]);
    const yearGames = gamesInYear(games, year);
    return NextResponse.json({ year, totalGames: yearGames.length, players: wrappedPlayers(yearGames, dir) });
  } catch (error) {
    console.error("Error building wrapped player list:", error);
    return NextResponse.json({ error: "Failed to load players" }, { status: 500 });
  }
}
