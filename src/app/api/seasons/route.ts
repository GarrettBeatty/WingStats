import { NextResponse } from "next/server";
import { betErrorResponse } from "@/lib/bet-errors";
import { currentSeason, housekeeping, pastSeasons } from "@/lib/seasons";

// GET /api/seasons - The season in progress and every finished one
export async function GET() {
  try {
    await housekeeping();
    return NextResponse.json({ current: currentSeason(), past: await pastSeasons() });
  } catch (error) {
    return betErrorResponse(error, "loading seasons");
  }
}
