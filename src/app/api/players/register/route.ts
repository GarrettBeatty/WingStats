import { NextRequest, NextResponse } from "next/server";
import { env } from "cloudflare:workers";
import { registerAlias } from "@/lib/players";

// POST /api/players/register - Link a Wingspan name to a Discord user.
// Called by the Discord bot's /register command; requires the shared BOT_API_KEY.
export async function POST(request: NextRequest) {
  const key = (env as unknown as { BOT_API_KEY?: string }).BOT_API_KEY;
  if (!key) {
    return NextResponse.json({ error: "Registration is not configured" }, { status: 503 });
  }
  if (request.headers.get("authorization") !== `Bearer ${key}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) as { discordUsername?: string; wingspanName?: string } | null;
  const discordUsername = body?.discordUsername?.trim();
  const wingspanName = body?.wingspanName?.trim();
  if (!discordUsername || !wingspanName || wingspanName.length > 64) {
    return NextResponse.json({ error: "discordUsername and wingspanName are required" }, { status: 400 });
  }

  const result = await registerAlias(discordUsername, wingspanName);
  if (!result.ok) {
    return NextResponse.json({ error: `'${wingspanName}' is already registered to another player`, owner: result.owner }, { status: 409 });
  }
  return NextResponse.json({ names: result.names });
}
