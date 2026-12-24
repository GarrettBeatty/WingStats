import { NextResponse } from "next/server";
import { getAllGames, getLeaderboard } from "@/lib/db";
import { loadPlayerDirectory } from "@/lib/players";
import { buildRivalryNetwork } from "@/lib/rivalries";

// GET /api/stats - Get dashboard statistics
export async function GET() {
  try {
    const [games, leaderboard, dir] = await Promise.all([
      getAllGames(),
      getLeaderboard(),
      loadPlayerDirectory(),
    ]);

    // Calculate overall stats
    let totalScore = 0;
    let gameCount = 0;
    let highestScore = 0;

    for (const game of games) {
      for (const player of game.players) {
        if (player.totalScore <= 0) continue; // unread score awaiting manual entry
        totalScore += player.totalScore;
        gameCount++;
        if (player.totalScore > highestScore) {
          highestScore = player.totalScore;
        }
      }
    }

    const averageScore = gameCount > 0 ? totalScore / gameCount : 0;

    // Calculate category averages across all games
    const categoryTotals = {
      birds: 0,
      bonus: 0,
      endOfRound: 0,
      eggs: 0,
      cachedFood: 0,
      tuckedCards: 0,
      nectar: 0,
      duetTokens: 0,
    };

    for (const game of games) {
      for (const player of game.players) {
        if (player.totalScore <= 0) continue; // unread score awaiting manual entry
        categoryTotals.birds += player.scores.birds;
        categoryTotals.bonus += player.scores.bonus;
        categoryTotals.endOfRound += player.scores.endOfRound;
        categoryTotals.eggs += player.scores.eggs;
        categoryTotals.cachedFood += player.scores.cachedFood;
        categoryTotals.tuckedCards += player.scores.tuckedCards;
        categoryTotals.nectar += player.scores.nectar || 0;
        categoryTotals.duetTokens += player.scores.duetTokens || 0;
      }
    }

    const categoryAverages =
      gameCount > 0
        ? {
            birds: categoryTotals.birds / gameCount,
            bonus: categoryTotals.bonus / gameCount,
            endOfRound: categoryTotals.endOfRound / gameCount,
            eggs: categoryTotals.eggs / gameCount,
            cachedFood: categoryTotals.cachedFood / gameCount,
            tuckedCards: categoryTotals.tuckedCards / gameCount,
            nectar: categoryTotals.nectar / gameCount,
            duetTokens: categoryTotals.duetTokens / gameCount,
          }
        : categoryTotals;

    return NextResponse.json({
      totalGames: games.length,
      totalPlayers: leaderboard.length,
      averageScore: Math.round(averageScore * 10) / 10,
      highestScore,
      categoryAverages,
      recentGames: games.slice(0, 5),
      topPlayers: leaderboard.slice(0, 3),
      rivalryNetwork: buildRivalryNetwork(games, dir),
    });
  } catch (error) {
    console.error("Error fetching stats:", error);
    return NextResponse.json(
      { error: "Failed to fetch stats" },
      { status: 500 }
    );
  }
}
