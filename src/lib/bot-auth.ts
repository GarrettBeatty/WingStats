import { NextRequest, NextResponse } from "next/server";
import { env } from "cloudflare:workers";

/**
 * Routes that act for a Discord user (registering, betting) trust the bot to
 * say who the user is, so they require the shared BOT_API_KEY. Returns an
 * error response, or null when the caller is the bot.
 */
export function requireBot(request: NextRequest): NextResponse | null {
  const key = (env as unknown as { BOT_API_KEY?: string }).BOT_API_KEY;
  if (!key) return NextResponse.json({ error: "The bot API is not configured" }, { status: 503 });
  if (request.headers.get("authorization") !== `Bearer ${key}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return null;
}
