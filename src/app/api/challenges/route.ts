import { NextRequest, NextResponse } from "next/server";
import { requireBot } from "@/lib/bot-auth";
import { betErrorResponse } from "@/lib/bet-errors";
import { createChallenge } from "@/lib/betting";
import { housekeeping } from "@/lib/seasons";

// POST /api/challenges { challenger, opponent, tableId?, selection, stake } - Challenge someone (bot only)
export async function POST(request: NextRequest) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    await housekeeping();
    const body = (await request.json().catch(() => null)) as
      | { challenger?: string; opponent?: string; tableId?: number | null; selection?: string; stake?: number }
      | null;
    if (!body?.challenger || !body.opponent || !body.selection || typeof body.stake !== "number") {
      return NextResponse.json({ error: "challenger, opponent, selection and stake are required" }, { status: 400 });
    }
    const result = await createChallenge(body.challenger, body.opponent, body.tableId ?? null, body.selection, body.stake);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return betErrorResponse(error, "creating the challenge");
  }
}
