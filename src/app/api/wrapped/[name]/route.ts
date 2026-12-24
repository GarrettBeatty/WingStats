import { NextRequest, NextResponse } from "next/server";
import { getAllGames } from "@/lib/db";
import { loadPlayerDirectory } from "@/lib/players";
import { buildWrapped, gamesInYear } from "@/lib/wrapped";

// GET /api/wrapped/[name]?year=2026 - A player's year in review
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ name: string }> }
) {
  try {
    const name = decodeURIComponent((await params).name).replace(/^@/, "");
    const year = Number(request.nextUrl.searchParams.get("year")) || new Date().getUTCFullYear();
    const [games, dir] = await Promise.all([getAllGames(), loadPlayerDirectory()]);
    const wrapped = buildWrapped(name, year, gamesInYear(games, year), dir);
    if (!wrapped) {
      return NextResponse.json({ error: `No games found for ${name} in ${year}` }, { status: 404 });
    }
    return NextResponse.json(wrapped);
  } catch (error) {
    console.error("Error building wrapped:", error);
    return NextResponse.json({ error: "Failed to build Wrapped" }, { status: 500 });
  }
}
