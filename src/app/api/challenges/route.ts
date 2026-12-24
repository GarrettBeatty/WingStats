import { NextRequest, NextResponse } from "next/server";
import { requireBot } from "@/lib/bot-auth";
import { betErrorResponse } from "@/lib/bet-errors";
import { openChallenges } from "@/lib/betting";
import { createChallenge } from "@/lib/challenges";
import { housekeeping } from "@/lib/seasons";

// GET /api/challenges[?username=] - Duels and futures challenges still in play
export async function GET(request: NextRequest) {
  try {
    await housekeeping();
    const username = request.nextUrl.searchParams.get("username") ?? undefined;
    return NextResponse.json({ challenges: await openChallenges(username) });
  } catch (error) {
    return betErrorResponse(error, "loading challenges");
  }
}

// POST /api/challenges { challenger, opponent, selection?, tableId?, stake, channelId? } - Challenge someone (bot only).
// No selection means a duel on their next game together.
export async function POST(request: NextRequest) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    const body = (await request.json().catch(() => null)) as
      | { challenger?: string; opponent?: string; tableId?: number | null; selection?: string | null; stake?: number; channelId?: string | null }
      | null;
    if (!body?.challenger || !body.opponent || typeof body.stake !== "number") {
      return NextResponse.json({ error: "challenger, opponent and stake are required" }, { status: 400 });
    }
    const result = await createChallenge({
      challenger: body.challenger,
      opponent: body.opponent,
      selection: body.selection ?? null,
      tableId: body.tableId ?? null,
      stake: body.stake,
      channelId: body.channelId ?? null,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return betErrorResponse(error, "creating the challenge");
  }
}
