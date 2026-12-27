import { NextRequest, NextResponse } from "next/server";
import { requireBot } from "@/lib/bot-auth";
import { betErrorResponse } from "@/lib/bet-errors";
import { joinLobby, leaveLobby, previewLobby, setLobbyMessage, startLobby } from "@/lib/lobbies";

// GET /api/lobbies/:id - The bets and odds a pending game would open with (bot only)
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    return NextResponse.json(await previewLobby(Number((await params).id)));
  } catch (error) {
    return betErrorResponse(error, "loading the lobby's odds");
  }
}

// POST /api/lobbies/:id { username, action: "join" | "leave" | "start" } - Someone pressed a button (bot only)
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    const id = Number((await params).id);
    const body = (await request.json().catch(() => null)) as { username?: string; action?: string } | null;
    if (!body?.username) return NextResponse.json({ error: "username is required" }, { status: 400 });
    switch (body.action) {
      case "join":
        return NextResponse.json({ lobby: await joinLobby(id, body.username) });
      case "leave":
        return NextResponse.json({ lobby: await leaveLobby(id, body.username) });
      case "start":
        return NextResponse.json(await startLobby(id, body.username));
      default:
        return NextResponse.json({ error: "action must be join, leave or start" }, { status: 400 });
    }
  } catch (error) {
    return betErrorResponse(error, "updating the lobby");
  }
}

// PATCH /api/lobbies/:id { messageId } - Where the bot posted it (bot only)
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    const body = (await request.json().catch(() => null)) as { messageId?: string } | null;
    if (!body?.messageId) return NextResponse.json({ error: "messageId is required" }, { status: 400 });
    await setLobbyMessage(Number((await params).id), body.messageId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return betErrorResponse(error, "saving the lobby post");
  }
}
