import { NextRequest, NextResponse } from "next/server";
import { env } from "cloudflare:workers";
import { getContainer } from "@cloudflare/containers";
import { loadPlayerDirectory } from "@/lib/players";
import type { ScoreBird } from "../../../../worker/index";

interface ScoreBirdPlayer {
  name: string;
  scores: {
    bird_points: number;
    bonus: number;
    cache: number;
    egg: number;
    end_of_round: number;
    tuck: number;
    nectar?: number;
    duet_pts?: number;
  };
  total: number;
}

// POST /api/parse - Parse a Wingspan score screenshot with the ScoreBird container.
// Used by the web upload form and the Discord bot.
export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as { image?: string };
    if (!body.image) {
      return NextResponse.json({ error: "Image data is required" }, { status: 400 });
    }

    // ScoreBird validates names against the known players, so send the current list with each request
    // (the container's disk is wiped whenever it restarts).
    const dir = await loadPlayerDirectory();
    const scorebird = getContainer(env.SCOREBIRD as unknown as DurableObjectNamespace<ScoreBird>, "scorebird");
    const response = await scorebird.fetch("http://scorebird/parse", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: body.image, players: dir.toScoreBirdJson() }),
    });

    if (!response.ok) {
      const errorData = (await response.json().catch(() => ({}))) as { detail?: string; error?: string };
      throw new Error(errorData.detail || errorData.error || `ScoreBird returned ${response.status}`);
    }

    const parsedData = (await response.json()) as {
      players: ScoreBirdPlayer[];
      winners?: string[];
      success?: boolean;
      error?: string | null;
      debug_image?: string | null;
    };

    const players = parsedData.players.map((player) => ({
      name: dir.canonicalName(player.name),
      birds: player.scores.bird_points || 0,
      bonus: player.scores.bonus || 0,
      endOfRound: player.scores.end_of_round || 0,
      eggs: player.scores.egg || 0,
      cachedFood: player.scores.cache || 0,
      tuckedCards: player.scores.tuck || 0,
      nectar: player.scores.nectar || 0,
      duetTokens: player.scores.duet_pts || 0,
      total: player.total || 0,
    }));

    return NextResponse.json({
      success: parsedData.success ?? true,
      error: parsedData.error ?? null,
      players,
      winners: parsedData.winners || [],
      debugImage: parsedData.debug_image || null,
    });
  } catch (error) {
    console.error("Error parsing image:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to parse image" },
      { status: 500 }
    );
  }
}
