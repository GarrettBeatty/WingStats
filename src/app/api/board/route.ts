import { NextRequest, NextResponse } from "next/server";
import { getAllGames } from "@/lib/db";
import { loadPlayerDirectory } from "@/lib/players";
import { buildBoard } from "@/lib/board";

const MAX_PLAYERS = 5;

// GET /api/board?players=a,b,c - Betting board for a table of players
// GET /api/board?game=<id>      - The board as it stood before that game, graded
export async function GET(request: NextRequest) {
  try {
    const gameId = request.nextUrl.searchParams.get("game");
    const [games, dir] = await Promise.all([getAllGames(), loadPlayerDirectory()]);

    if (gameId) {
      const game = games.find((g) => g.id === gameId);
      if (!game) return NextResponse.json({ error: "Game not found" }, { status: 404 });
      const scored = game.players.filter((p) => p.totalScore > 0).map((p) => p.playerName);
      if (scored.length < 2) {
        return NextResponse.json({ error: "This game needs at least two scored players to grade" }, { status: 400 });
      }
      return NextResponse.json(buildBoard(games, dir, scored, { game }));
    }

    const names = (request.nextUrl.searchParams.get("players") ?? "")
      .split(",")
      .map((n) => n.trim().replace(/^@/, ""))
      .filter(Boolean);
    const unique = new Set(names.map((n) => n.toLowerCase()));
    if (unique.size < 2) return NextResponse.json({ error: "Pick at least two players" }, { status: 400 });
    if (unique.size > MAX_PLAYERS) {
      return NextResponse.json({ error: `Wingspan seats at most ${MAX_PLAYERS} players` }, { status: 400 });
    }
    return NextResponse.json(buildBoard(games, dir, names));
  } catch (error) {
    console.error("Error building board:", error);
    return NextResponse.json({ error: "Failed to build the board" }, { status: 500 });
  }
}
