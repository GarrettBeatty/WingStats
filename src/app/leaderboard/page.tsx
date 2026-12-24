"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { LeaderboardTable, type LeaderboardEntry, type SortKey } from "@/components/game/leaderboard-table";

interface PlayerStats {
  playerName: string;
  discordUsername?: string;
  aliases?: string[];
  gamesPlayed: number;
  winRate: number;
  averageScore: number;
}

interface RatingRow {
  name: string;
  rating: number;
  provisional: boolean;
  form: ("W" | "L")[];
  currentStreak: { kind: "W" | "L"; length: number } | null;
}

const SORTS: { key: SortKey; label: string; describe: string }[] = [
  { key: "rating", label: "Rating", describe: "Ranked by Elo rating: beating stronger players counts for more. Players with under 10 games are provisional and listed last." },
  { key: "averageScore", label: "Avg score", describe: "Ranked by average score" },
  { key: "winRate", label: "Win rate", describe: "Ranked by win rate" },
];

export default function LeaderboardPage() {
  const [players, setPlayers] = useState<Omit<LeaderboardEntry, "rank">[]>([]);
  const [sort, setSort] = useState<SortKey>("rating");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function fetchLeaderboard() {
      try {
        const [playersRes, ratingsRes] = await Promise.all([fetch("/api/players"), fetch("/api/ratings")]);
        if (!playersRes.ok) throw new Error("Failed to fetch leaderboard");
        const data = (await playersRes.json()) as { players: PlayerStats[] };
        // Ratings are a bonus: the table still works on stats alone.
        const ratings = ratingsRes.ok ? ((await ratingsRes.json()) as { players: RatingRow[] }).players : [];
        const byName = new Map(ratings.map((r) => [r.name.toLowerCase(), r]));

        setPlayers(
          data.players.map((p) => {
            const r = byName.get((p.discordUsername || p.playerName).toLowerCase());
            return {
              playerName: p.playerName,
              discordUsername: p.discordUsername,
              aliases: p.aliases,
              gamesPlayed: p.gamesPlayed,
              winRate: p.winRate,
              averageScore: p.averageScore,
              rating: r?.rating ?? null,
              provisional: r?.provisional ?? true,
              form: r?.form ?? [],
              currentStreak: r?.currentStreak ?? null,
            };
          }),
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load leaderboard");
      } finally {
        setLoading(false);
      }
    }
    fetchLeaderboard();
  }, []);

  const entries = useMemo<LeaderboardEntry[]>(() => {
    const value = (p: Omit<LeaderboardEntry, "rank">) =>
      sort === "rating" ? (p.rating ?? 0) : sort === "averageScore" ? p.averageScore : p.winRate;
    const sorted = [...players].sort((x, y) => {
      if (sort === "rating" && x.provisional !== y.provisional) return Number(x.provisional) - Number(y.provisional);
      return value(y) - value(x);
    });
    // Competition ranking (1, 1, 3); provisional players aren't ranked on the rating board.
    let rank = 0;
    let prev: number | null = null;
    return sorted.map((p, i) => {
      if (sort === "rating" && p.provisional) return { ...p, rank: null };
      if (value(p) !== prev) rank = i + 1;
      prev = value(p);
      return { ...p, rank };
    });
  }, [players, sort]);

  if (loading) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Leaderboard</h1>
          <p className="text-muted-foreground">Loading rankings...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Leaderboard</h1>
          <p className="text-red-500">{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Leaderboard</h1>
        <p className="text-muted-foreground">
          {entries.length > 0
            ? SORTS.find((s) => s.key === sort)?.describe
            : "No players yet. Upload a game to get started!"}
        </p>
      </div>

      {entries.length === 0 ? (
        <Card className="p-12 text-center">
          <CardContent>
            <p className="text-lg text-muted-foreground mb-4">No players on the leaderboard yet</p>
            <Link href="/games/new">
              <Badge className="cursor-pointer px-6 py-3 text-base">Upload Your First Score</Badge>
            </Link>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <CardTitle>Top Players</CardTitle>
            <div className="inline-flex rounded-md border p-0.5 text-sm" role="group" aria-label="Rank by">
              {SORTS.map((s) => (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => setSort(s.key)}
                  aria-pressed={sort === s.key}
                  className={`rounded px-2.5 py-1 transition-colors ${sort === s.key ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </CardHeader>
          <CardContent>
            <LeaderboardTable entries={entries} sort={sort} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
