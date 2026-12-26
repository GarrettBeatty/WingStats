import { NextRequest, NextResponse } from "next/server";
import { betErrorResponse } from "@/lib/bet-errors";
import { housekeeping } from "@/lib/seasons";
import { bettableTables, recentTables } from "@/lib/betting";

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
