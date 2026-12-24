import { NextRequest, NextResponse } from "next/server";
import { requireBot } from "@/lib/bot-auth";
import { betErrorResponse } from "@/lib/bet-errors";
import { housekeeping } from "@/lib/seasons";
import { bettableTables, openTable, recentTables } from "@/lib/betting";

// GET /api/tables          - Tables taking bets right now
// GET /api/tables?recent=1 - The latest tables, open or settled
export async function GET(request: NextRequest) {
  try {
    await housekeeping();
    const recent = request.nextUrl.searchParams.get("recent");
    return NextResponse.json({ tables: recent ? await recentTables() : await bettableTables() });
  } catch (error) {
    return betErrorResponse(error, "loading tables");
  }
}

// POST /api/tables { createdBy, players: string[], lockMinutes?, channelId? } - Open a table (bot only)
export async function POST(request: NextRequest) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    await housekeeping();
    const body = (await request.json().catch(() => null)) as { createdBy?: string; players?: string[]; lockMinutes?: number; channelId?: string } | null;
    if (!body?.createdBy || !Array.isArray(body.players)) {
      return NextResponse.json({ error: "createdBy and players are required" }, { status: 400 });
    }
    const result = await openTable(body.createdBy, body.players, body.lockMinutes, body.channelId ?? null);
    return NextResponse.json(result, { status: result.existing ? 200 : 201 });
  } catch (error) {
    return betErrorResponse(error, "opening a table");
  }
}
