import { NextRequest, NextResponse } from "next/server";
import { betErrorResponse } from "@/lib/bet-errors";
import { openChallenges } from "@/lib/betting";
import { housekeeping } from "@/lib/seasons";

// GET /api/challenges[?username=] - Duels and futures challenges still in play
export async function GET(request: NextRequest) {
  try {
    await housekeeping();
    const username = request.nextUrl.searchParams.get("username") ?? undefined;
    return NextResponse.json({ challenges: await openChallenges(username) });
  } catch (error) {
    return betErrorResponse(error, "loading challenges");
  }
}
