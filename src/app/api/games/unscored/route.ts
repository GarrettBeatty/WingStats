import { NextResponse } from "next/server";
import { getAllGames } from "@/lib/db";
import { CATEGORIES } from "@/lib/analytics";

// GET /api/games/unscored - Games with players whose scores never got entered
export async function GET() {
  try {
    const games = await getAllGames();
    const unscored = games
      .map((g) => ({
        game: g,
        missing: g.players.filter((p) => p.totalScore === 0 && CATEGORIES.every((c) => !p.scores[c])),
      }))
      .filter((x) => x.missing.length > 0)
      .map(({ game, missing }) => ({
        id: game.id,
        playedAt: game.playedAt,
        uploadedBy: game.uploadedBy,
        players: game.players.map((p) => ({ name: p.playerName, total: p.totalScore })),
        missing: missing.map((p) => p.playerName),
      }));
    return NextResponse.json({ games: unscored });
  } catch (error) {
    console.error("Error listing unscored games:", error);
    return NextResponse.json({ error: "Failed to list unscored games" }, { status: 500 });
  }
}
