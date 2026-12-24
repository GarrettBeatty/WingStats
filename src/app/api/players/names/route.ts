import { NextResponse } from "next/server";
import { loadPlayerDirectory } from "@/lib/players";

// GET /api/players/names - Get all registered player names
export async function GET() {
  try {
    const dir = await loadPlayerDirectory();
    const players = dir.getAllDiscordUsers().map((discord) => ({
      discord,
      wingspanNames: dir.getWingspanNames(discord),
    }));

    return NextResponse.json({
      wingspanNames: dir.getAllWingspanNames(),
      players,
    });
  } catch (error) {
    console.error("Error fetching player names:", error);
    return NextResponse.json(
      { error: "Failed to fetch player names" },
      { status: 500 }
    );
  }
}
