import { NextRequest, NextResponse } from "next/server";
import { requireBot } from "@/lib/bot-auth";
import { betErrorResponse } from "@/lib/bet-errors";
import { createLobby } from "@/lib/lobbies";

const strings = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);

// POST /api/lobbies { host, invited?, guests?, stake?, lockMinutes?, channelId? } - Post a /play lobby (bot only).
// With nobody invited, anyone can join.
export async function POST(request: NextRequest) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    const body = (await request.json().catch(() => null)) as
      | { host?: string; invited?: unknown; guests?: unknown; stake?: number | null; lockMinutes?: number | null; channelId?: string | null }
      | null;
    if (!body?.host) return NextResponse.json({ error: "host is required" }, { status: 400 });
    const lobby = await createLobby({
      host: body.host,
      invited: strings(body.invited),
      guests: strings(body.guests),
      stake: body.stake ?? 0,
      lockMinutes: body.lockMinutes,
      channelId: body.channelId,
    });
    return NextResponse.json({ lobby }, { status: 201 });
  } catch (error) {
    return betErrorResponse(error, "opening the lobby");
  }
}
