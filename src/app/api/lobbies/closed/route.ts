import { NextRequest, NextResponse } from "next/server";
import { requireBot } from "@/lib/bot-auth";
import { betErrorResponse } from "@/lib/bet-errors";
import { markLobbyClosedAnnounced, unannouncedClosedLobbies } from "@/lib/lobbies";

// GET /api/lobbies/closed - Lobbies that timed out and whose posts need closing (bot only)
export async function GET(request: NextRequest) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    return NextResponse.json({ lobbies: await unannouncedClosedLobbies() });
  } catch (error) {
    return betErrorResponse(error, "loading closed lobbies");
  }
}

// POST /api/lobbies/closed { id } - The bot closed this lobby's post
export async function POST(request: NextRequest) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    const body = (await request.json().catch(() => null)) as { id?: number } | null;
    if (typeof body?.id !== "number") return NextResponse.json({ error: "id is required" }, { status: 400 });
    await markLobbyClosedAnnounced(body.id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return betErrorResponse(error, "marking the lobby");
  }
}
