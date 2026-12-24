import { NextRequest, NextResponse } from "next/server";
import { requireBot } from "@/lib/bot-auth";
import { betErrorResponse } from "@/lib/bet-errors";
import { balanceOf, betsFor, placeBet, standings } from "@/lib/betting";

// GET /api/bets              - Seed standings for everyone who has bet
// GET /api/bets?username=x   - One bettor's balance and recent bets
export async function GET(request: NextRequest) {
  try {
    const username = request.nextUrl.searchParams.get("username");
    if (username) return NextResponse.json({ username, balance: await balanceOf(username), bets: await betsFor(username) });
    return NextResponse.json({ standings: await standings() });
  } catch (error) {
    return betErrorResponse(error, "loading bets");
  }
}

// POST /api/bets { username, tableId?, selections: string[], stake } - Place a bet (bot only)
export async function POST(request: NextRequest) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    const body = (await request.json().catch(() => null)) as
      | { username?: string; tableId?: number | null; selections?: string[]; stake?: number }
      | null;
    if (!body?.username || !Array.isArray(body.selections) || typeof body.stake !== "number") {
      return NextResponse.json({ error: "username, selections and stake are required" }, { status: 400 });
    }
    const result = await placeBet(body.username, body.tableId ?? null, body.selections, body.stake);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return betErrorResponse(error, "placing the bet");
  }
}
