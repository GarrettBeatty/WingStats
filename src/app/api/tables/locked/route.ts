import { NextRequest, NextResponse } from "next/server";
import { requireBot } from "@/lib/bot-auth";
import { betErrorResponse } from "@/lib/bet-errors";
import { housekeeping } from "@/lib/seasons";
import { markLockAnnounced, unannouncedLocks } from "@/lib/betting";

// GET /api/tables/locked - Tables whose betting just closed on its timer (bot only)
export async function GET(request: NextRequest) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    await housekeeping();
    return NextResponse.json({ tables: await unannouncedLocks() });
  } catch (error) {
    return betErrorResponse(error, "loading locked tables");
  }
}

// POST /api/tables/locked { id } - The bot posted that this table is locked
export async function POST(request: NextRequest) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    await housekeeping();
    const body = (await request.json().catch(() => null)) as { id?: number } | null;
    if (typeof body?.id !== "number") return NextResponse.json({ error: "id is required" }, { status: 400 });
    await markLockAnnounced(body.id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return betErrorResponse(error, "marking the table");
  }
}
