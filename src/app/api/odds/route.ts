import { NextRequest, NextResponse } from "next/server";
import { getAllGames } from "@/lib/db";
import { loadPlayerDirectory } from "@/lib/players";
import { identityOf, participants, scoredGames } from "@/lib/analytics";
import { computeRatings, START_RATING } from "@/lib/ratings";

const MAX_PLAYERS = 5; // Wingspan's player limit

// GET /api/odds?players=a,b,c - Each player's chance to win a game with exactly these players
export async function GET(request: NextRequest) {
  try {
    const names = (request.nextUrl.searchParams.get("players") ?? "")
      .split(",")
      .map((n) => n.trim().replace(/^@/, ""))
      .filter(Boolean);

    const [games, dir] = await Promise.all([getAllGames(), loadPlayerDirectory()]);
    const seen = new Set<string>();
    const lineup = names
      .map((n) => identityOf(n, dir))
      .filter((p) => !seen.has(p.id) && seen.add(p.id));
    if (lineup.length < 2) return NextResponse.json({ error: "Pick at least two players" }, { status: 400 });
    if (lineup.length > MAX_PLAYERS) return NextResponse.json({ error: `Wingspan seats at most ${MAX_PLAYERS} players` }, { status: 400 });

    const ratings = computeRatings(games, dir).players;

    // Multiplayer Elo (Plackett-Luce): each player's strength is 10^(rating/400),
    // and their chance to win is their share of the table's total strength.
    // For two players this is exactly the usual Elo expectation.
    const strength = lineup.map((p) => 10 ** ((ratings.get(p.id)?.rating ?? START_RATING) / 400));
    const total = strength.reduce((s, x) => s + x, 0);

    // How this exact group has actually done when they played together.
    const ids = new Set(lineup.map((p) => p.id));
    const history = lineup.map(() => ({ wins: 0, scoreSum: 0 }));
    let sameTableGames = 0;
    let lastPlayed: string | null = null;
    for (const game of scoredGames(games)) {
      const people = participants(game, dir);
      if (people.length !== ids.size || !people.every((p) => ids.has(p.id))) continue;
      sameTableGames++;
      lastPlayed = game.playedAt;
      lineup.forEach((p, i) => {
        const me = people.find((x) => x.id === p.id)!;
        history[i].scoreSum += me.score;
        if (me.isWinner) history[i].wins++;
      });
    }

    const players = lineup
      .map((p, i) => {
        const r = ratings.get(p.id);
        return {
          name: r?.name ?? p.label,
          rating: r?.rating ?? START_RATING,
          games: r?.games ?? 0,
          provisional: r?.provisional ?? true,
          winChance: Math.round((strength[i] / total) * 1000) / 10,
          together: sameTableGames
            ? { wins: history[i].wins, averageScore: Math.round(history[i].scoreSum / sameTableGames) }
            : null,
        };
      })
      .sort((a, b) => b.winChance - a.winChance);

    return NextResponse.json({ players, sameTableGames, lastPlayed });
  } catch (error) {
    console.error("Error computing odds:", error);
    return NextResponse.json({ error: "Failed to compute odds" }, { status: 500 });
  }
}
