import { NextRequest, NextResponse } from "next/server";
import { requireBot } from "@/lib/bot-auth";
import { betErrorResponse } from "@/lib/bet-errors";
import { housekeeping } from "@/lib/seasons";
import { getTable, lockTable } from "@/lib/betting";

// POST /api/tables/:id/lock - Close betting now, e.g. when the game starts (bot only)
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requireBot(request);
  if (denied) return denied;
  try {
    await housekeeping();
    const id = Number((await params).id);
    await lockTable(id, true); // the bot posts the news itself
    return NextResponse.json({ table: await getTable(id) });
  } catch (error) {
    return betErrorResponse(error, "locking the table");
  }
}
