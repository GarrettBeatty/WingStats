import { NextRequest, NextResponse } from "next/server";
import { requireBot } from "@/lib/bot-auth";
import { betErrorResponse } from "@/lib/bet-errors";
import { respondToChallenge } from "@/lib/betting";
import { housekeeping } from "@/lib/seasons";

// POST /api/challenges/:id { username, accept } - The opponent answers a challenge (bot only)
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    await housekeeping();
    const body = (await request.json().catch(() => null)) as { username?: string; accept?: boolean } | null;
    if (!body?.username || typeof body.accept !== "boolean") {
      return NextResponse.json({ error: "username and accept are required" }, { status: 400 });
    }
    const challenge = await respondToChallenge(Number((await params).id), body.username, body.accept);
    return NextResponse.json({ challenge });
  } catch (error) {
    return betErrorResponse(error, "answering the challenge");
  }
}
