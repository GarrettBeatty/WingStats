import { NextRequest, NextResponse } from "next/server";
import { requireBot } from "@/lib/bot-auth";
import { betErrorResponse } from "@/lib/bet-errors";
import { housekeeping } from "@/lib/seasons";
import { bailout } from "@/lib/betting";

// POST /api/bets/bailout { username } - Top a broke bettor back up (bot only)
export async function POST(request: NextRequest) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    await housekeeping();
    const body = (await request.json().catch(() => null)) as { username?: string } | null;
    if (!body?.username) return NextResponse.json({ error: "username is required" }, { status: 400 });
    return NextResponse.json({ balance: await bailout(body.username) });
  } catch (error) {
    return betErrorResponse(error, "bailing out");
  }
}
