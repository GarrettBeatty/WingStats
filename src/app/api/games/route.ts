import { NextRequest, NextResponse } from "next/server";
import { createGame, getAllGames, getRecentGames, type CreateGameInput } from "@/lib/db";
import { loadPlayerDirectory } from "@/lib/players";
import { computeRatings } from "@/lib/ratings";
import { settleForGame, type Settlement } from "@/lib/betting";
import { housekeeping } from "@/lib/seasons";
import { settleDuels, type SettledDuel } from "@/lib/challenges";

// GET /api/games - List recent games
export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const limit = parseInt(searchParams.get("limit") || "10");

    const games = await getRecentGames(limit);

    return NextResponse.json({ games });
  } catch (error) {
    console.error("Error fetching games:", error);
    return NextResponse.json(
      { error: "Failed to fetch games" },
      { status: 500 }
    );
  }
}

// POST /api/games - Create a new game
export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as Partial<CreateGameInput>;

    // Validate required fields
    if (!body.playedAt || !body.players || body.players.length === 0) {
      return NextResponse.json(
        { error: "playedAt and players are required" },
        { status: 400 }
      );
    }

    // Validate players
    for (const player of body.players) {
      if (!player.name) {
        return NextResponse.json(
          { error: "Each player must have a name" },
          { status: 400 }
        );
      }
    }

    const game = await createGame({
      playedAt: body.playedAt,
      players: body.players,
      uploadedBy: body.uploadedBy,
      imageUrl: body.imageUrl,
    });

    // Rating changes from this game, for the Discord bot's reply. Best effort:
    // the game is already saved, so a failure here shouldn't fail the request.
    let ratingChanges: { name: string; delta: number; rating: number }[] = [];
    try {
      const [games, dir] = await Promise.all([getAllGames(), loadPlayerDirectory()]);
      ratingChanges = (computeRatings(games, dir).changesByGame.get(game.id) ?? []).map((c) => ({
        name: c.name,
        delta: c.delta,
        rating: c.after,
      }));
    } catch (err) {
      console.error("Error computing rating changes:", err);
    }

    // Settle any open betting table for this lineup. Also best effort.
    let bets: Settlement | null = null;
    let duels: SettledDuel[] = [];
    try {
      await housekeeping();
      bets = await settleForGame(game);
      duels = await settleDuels(game);
    } catch (err) {
      console.error("Error settling bets:", err);
    }

    return NextResponse.json({ game, ratingChanges, bets, duels }, { status: 201 });
  } catch (error) {
    console.error("Error creating game:", error);
    return NextResponse.json(
      { error: "Failed to create game" },
      { status: 500 }
    );
  }
}
