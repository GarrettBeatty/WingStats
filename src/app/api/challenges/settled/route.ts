import { NextRequest, NextResponse } from "next/server";
import { requireBot } from "@/lib/bot-auth";
import { betErrorResponse } from "@/lib/bet-errors";
import { markChallengesAnnounced, unannouncedChallenges } from "@/lib/challenges";

// GET /api/challenges/settled - Settled duels and futures challenges the bot hasn't posted (bot only)
export async function GET(request: NextRequest) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    return NextResponse.json({ challenges: await unannouncedChallenges() });
  } catch (error) {
    return betErrorResponse(error, "loading settled challenges");
  }
}

// POST /api/challenges/settled { ids } - Mark them posted (bot only)
export async function POST(request: NextRequest) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    const body = (await request.json().catch(() => null)) as { ids?: number[] } | null;
    await markChallengesAnnounced((body?.ids ?? []).filter((id) => Number.isInteger(id)));
    return NextResponse.json({ ok: true });
  } catch (error) {
    return betErrorResponse(error, "marking challenges posted");
  }
}
