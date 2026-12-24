import { NextRequest, NextResponse } from "next/server";
import { requireBot } from "@/lib/bot-auth";
import { betErrorResponse } from "@/lib/bet-errors";
import { markSeasonAnnounced, unannouncedSeasons } from "@/lib/seasons";

// GET /api/seasons/announce - Finished seasons the bot still has to post (bot only)
export async function GET(request: NextRequest) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    return NextResponse.json(await unannouncedSeasons());
  } catch (error) {
    return betErrorResponse(error, "loading seasons");
  }
}

// POST /api/seasons/announce { season } - The bot posted this season's results
export async function POST(request: NextRequest) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    const body = (await request.json().catch(() => null)) as { season?: string } | null;
    if (!body?.season) return NextResponse.json({ error: "season is required" }, { status: 400 });
    await markSeasonAnnounced(body.season);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return betErrorResponse(error, "marking the season");
  }
}
