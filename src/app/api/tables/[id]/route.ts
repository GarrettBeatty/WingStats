import { NextRequest, NextResponse } from "next/server";
import { betErrorResponse } from "@/lib/bet-errors";
import { housekeeping } from "@/lib/seasons";
import { getTable } from "@/lib/betting";

// GET /api/tables/:id - A table's board and every bet on it
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await housekeeping();
    const table = await getTable(Number((await params).id));
    if (!table) return NextResponse.json({ error: "Table not found" }, { status: 404 });
    return NextResponse.json({ table });
  } catch (error) {
    return betErrorResponse(error, "loading the table");
  }
}
