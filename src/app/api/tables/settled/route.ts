import { NextRequest, NextResponse } from "next/server";
import { requireBot } from "@/lib/bot-auth";
import { betErrorResponse } from "@/lib/bet-errors";
import { markSettlementAnnounced, unannouncedSettlements } from "@/lib/betting";

// GET /api/tables/settled - Settled tables whose results haven't been posted (bot only)
export async function GET(request: NextRequest) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    return NextResponse.json({ tables: await unannouncedSettlements() });
  } catch (error) {
    return betErrorResponse(error, "loading settled tables");
  }
}

// POST /api/tables/settled { id } - The bot posted this table's results
export async function POST(request: NextRequest) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    const body = (await request.json().catch(() => null)) as { id?: number } | null;
    if (typeof body?.id !== "number") return NextResponse.json({ error: "id is required" }, { status: 400 });
    await markSettlementAnnounced(body.id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return betErrorResponse(error, "marking the table");
  }
}
