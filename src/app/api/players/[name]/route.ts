import { NextRequest, NextResponse } from "next/server";
import {
  calculatePlayerStatsAggregated,
  getAllGames,
  getGamesByPlayerAggregated,
} from "@/lib/db";
import { loadPlayerDirectory } from "@/lib/players";
import { identityOf } from "@/lib/analytics";
import { computeRatings } from "@/lib/ratings";
import { recordsFor, timelineFor } from "@/lib/records";

// GET /api/players/[name] - Get stats for a specific player (by Discord username or Wingspan name)
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ name: string }> }
) {
  try {
    const { name } = await params;
    let decodedName = decodeURIComponent(name);

    // Strip @ prefix if present (common when users type @username)
    if (decodedName.startsWith("@")) {
      decodedName = decodedName.slice(1);
    }

    // Resolve identity to handle both Discord usernames and Wingspan names
    const dir = await loadPlayerDirectory();
    const identity = dir.resolvePlayerIdentity(decodedName);

    const stats = await calculatePlayerStatsAggregated(decodedName);

    if (!stats) {
      return NextResponse.json({ error: "Player not found" }, { status: 404 });
    }

    // Get all games for charts and history (aggregated if registered)
    const allGames = await getGamesByPlayerAggregated(decodedName);

    // Rating history needs everyone's games; records only need this player's.
    const { id } = identityOf(decodedName, dir);
    const rating = computeRatings(await getAllGames(), dir).players.get(id) ?? null;
    const records = recordsFor(timelineFor(id, allGames, dir));

    return NextResponse.json({
      stats,
      recentGames: allGames.slice(0, 10), // Keep recent games for backward compatibility
      allGames, // All games for charts
      rating: rating && {
        rating: rating.rating,
        peak: rating.peak,
        games: rating.games,
        provisional: rating.provisional,
        history: rating.history.map(({ playedAt, rating: r }) => ({ playedAt, rating: r })),
      },
      records,
      identity: {
        isRegistered: identity.isRegistered,
        discordUsername: identity.discordUsername,
        wingspanNames: identity.wingspanNames,
      },
    });
  } catch (error) {
    console.error("Error fetching player stats:", error);
    return NextResponse.json(
      { error: "Failed to fetch player stats" },
      { status: 500 }
    );
  }
}
