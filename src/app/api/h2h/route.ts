import { NextRequest, NextResponse } from "next/server";
import { getAllGames } from "@/lib/db";
import { loadPlayerDirectory } from "@/lib/players";
import { CATEGORIES, identityOf, participants, scoredGames } from "@/lib/analytics";
import { computeRatings, expectedScore } from "@/lib/ratings";
import type { ScoreBreakdown } from "@/types/wingspan";

// GET /api/h2h?a=<player>&b=<player> - Head-to-head record between two players
export async function GET(request: NextRequest) {
  try {
    const a = request.nextUrl.searchParams.get("a")?.replace(/^@/, "");
    const b = request.nextUrl.searchParams.get("b")?.replace(/^@/, "");
    if (!a || !b) return NextResponse.json({ error: "Pick two players" }, { status: 400 });

    const [games, dir] = await Promise.all([getAllGames(), loadPlayerDirectory()]);
    const A = identityOf(a, dir);
    const B = identityOf(b, dir);
    if (A.id === B.id) return NextResponse.json({ error: "Pick two different players" }, { status: 400 });

    const shared: { gameId: string; playedAt: string; a: number; b: number; aScores: ScoreBreakdown; bScores: ScoreBreakdown; playerCount: number }[] = [];
    for (const game of scoredGames(games)) {
      const people = participants(game, dir);
      const pa = people.find((p) => p.id === A.id);
      const pb = people.find((p) => p.id === B.id);
      if (pa && pb) {
        shared.push({ gameId: game.id, playedAt: game.playedAt, a: pa.score, b: pb.score, aScores: pa.scores, bScores: pb.scores, playerCount: people.length });
      }
    }

    const aWins = shared.filter((g) => g.a > g.b).length;
    const bWins = shared.filter((g) => g.b > g.a).length;
    const n = Math.max(shared.length, 1);

    // Average points each player gets per category in shared games.
    const categories = CATEGORIES.map((c) => {
      const aAvg = shared.reduce((s, g) => s + (g.aScores[c] || 0), 0) / n;
      const bAvg = shared.reduce((s, g) => s + (g.bScores[c] || 0), 0) / n;
      return { category: c, a: Math.round(aAvg * 10) / 10, b: Math.round(bAvg * 10) / 10 };
    }).filter((c) => c.a > 0 || c.b > 0);

    const margins = shared.map((g) => g.a - g.b);
    const ratings = computeRatings(games, dir).players;
    const ra = ratings.get(A.id)?.rating ?? null;
    const rb = ratings.get(B.id)?.rating ?? null;
    const biggest = (sign: 1 | -1) => {
      const g = shared.filter((x) => sign * (x.a - x.b) > 0).sort((x, y) => sign * (y.a - y.b) - sign * (x.a - x.b))[0];
      return g ? { gameId: g.gameId, playedAt: g.playedAt, a: g.a, b: g.b, margin: Math.abs(g.a - g.b) } : null;
    };

    return NextResponse.json({
      a: { id: A.id, name: A.label, rating: ra },
      b: { id: B.id, name: B.label, rating: rb },
      sharedGames: shared.length,
      aWins,
      bWins,
      ties: shared.length - aWins - bWins,
      averageScore: {
        a: shared.length ? Math.round(shared.reduce((s, g) => s + g.a, 0) / shared.length) : null,
        b: shared.length ? Math.round(shared.reduce((s, g) => s + g.b, 0) / shared.length) : null,
      },
      averageMargin: shared.length ? Math.round((margins.reduce((s, x) => s + x, 0) / shared.length) * 10) / 10 : null,
      winProbability: ra !== null && rb !== null ? Math.round(expectedScore(ra, rb) * 100) : null,
      categories,
      biggestWin: { a: biggest(1), b: biggest(-1) },
      recent: shared.slice(-10).reverse().map(({ gameId, playedAt, a, b, playerCount }) => ({ gameId, playedAt, a, b, playerCount })),
    });
  } catch (error) {
    console.error("Error building head-to-head:", error);
    return NextResponse.json({ error: "Failed to load head-to-head" }, { status: 500 });
  }
}
