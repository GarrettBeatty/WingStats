import { NextRequest, NextResponse } from "next/server";
import { requireBot } from "@/lib/bot-auth";
import { betErrorResponse } from "@/lib/bet-errors";
import { BetError, balanceOf, betsFor, challengesFor, placeBet, potsWhere } from "@/lib/betting";
import { ACHIEVEMENTS, standingFor, standings } from "@/lib/bettor-stats";
import { currentSeason, futureBetsFor, housekeeping, placeFutureBet } from "@/lib/seasons";

// GET /api/bets              - Seed standings with stats and achievements
// GET /api/bets?username=x   - One bettor's balance, stats and recent bets
export async function GET(request: NextRequest) {
  try {
    await housekeeping();
    const username = request.nextUrl.searchParams.get("username");
    if (username) {
      const [balance, bets, futures, challenges, pots, standing] = await Promise.all([
        balanceOf(username),
        betsFor(username),
        futureBetsFor(username, undefined, 10),
        challengesFor(username),
        potsWhere({ username }, 10),
        standingFor(username),
      ]);
      return NextResponse.json({ username, balance, bets, futures, challenges, pots, standing, achievements: ACHIEVEMENTS, season: currentSeason() });
    }
    return NextResponse.json({ standings: await standings(), achievements: ACHIEVEMENTS, season: currentSeason() });
  } catch (error) {
    return betErrorResponse(error, "loading bets");
  }
}

// POST /api/bets { username, tableId?, selections: string[], stake } - Place a bet (bot only).
// Futures picks ("future:...") are single bets on the month-long markets.
export async function POST(request: NextRequest) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    await housekeeping();
    const body = (await request.json().catch(() => null)) as
      | { username?: string; tableId?: number | null; selections?: string[]; stake?: number }
      | null;
    if (!body?.username || !Array.isArray(body.selections) || typeof body.stake !== "number") {
      return NextResponse.json({ error: "username, selections and stake are required" }, { status: 400 });
    }
    const picks = body.selections.filter(Boolean);
    const futures = picks.filter((s) => s.startsWith("future:"));
    if (futures.length) {
      if (picks.length > 1) throw new BetError("Futures are single bets: one pick, no parlays");
      return NextResponse.json({ future: true, ...(await placeFutureBet(body.username, futures[0], body.stake)) }, { status: 201 });
    }
    const result = await placeBet(body.username, body.tableId ?? null, picks, body.stake);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return betErrorResponse(error, "placing the bet");
  }
}
