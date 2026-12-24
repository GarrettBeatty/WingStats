import { NextResponse } from "next/server";
import { betErrorResponse } from "@/lib/bet-errors";
import { currentSeason, futureBetsFor, futuresBoard, housekeeping } from "@/lib/seasons";

// GET /api/futures - This month's futures board and the bets on it
export async function GET() {
  try {
    await housekeeping();
    const board = await futuresBoard();
    return NextResponse.json({ ...board, label: currentSeason().label, bets: await futureBetsFor(null, board.season) });
  } catch (error) {
    return betErrorResponse(error, "loading futures");
  }
}
