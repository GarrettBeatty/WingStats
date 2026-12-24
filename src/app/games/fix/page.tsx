"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

interface UnscoredGame {
  id: string;
  playedAt: string;
  uploadedBy?: string;
  players: { name: string; total: number }[];
  missing: string[];
}

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

/** Same day, same players and same scores as another game in the list: probably uploaded twice. */
function duplicateOf(game: UnscoredGame, others: UnscoredGame[]) {
  const key = (g: UnscoredGame) =>
    g.playedAt.slice(0, 10) + "|" + g.players.map((p) => `${p.name.toLowerCase()}:${p.total}`).sort().join(",");
  return others.find((g) => key(g) === key(game)) ?? null;
}

export default function FixItPage() {
  const [games, setGames] = useState<UnscoredGame[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/games/unscored")
      .then((r) => {
        if (!r.ok) throw new Error("Failed to load games");
        return r.json() as Promise<{ games: UnscoredGame[] }>;
      })
      .then((d) => setGames(d.games))
      .catch((e: Error) => setError(e.message));
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <Link href="/games" className="text-sm text-muted-foreground hover:underline">
          ← All games
        </Link>
        <h1 className="mt-1 text-3xl font-bold tracking-tight">Fix-it Queue</h1>
        <p className="text-muted-foreground">
          Games where ScoreBird couldn&apos;t read someone&apos;s score. Those players are left out of stats, ratings and
          Wrapped for that game until the scores are filled in.
        </p>
      </div>

      {error && <p className="text-red-500">{error}</p>}
      {!games && !error && <p className="text-muted-foreground">Loading...</p>}

      {games && games.length === 0 && (
        <Card className="p-8 text-center">
          <CardContent className="text-muted-foreground">Nothing to fix. Every game has its scores.</CardContent>
        </Card>
      )}

      {games?.map((game, i) => {
        // Flag the newer copy (the list is newest first) when an older one matches.
        const dup = duplicateOf(game, games.slice(i + 1));
        return (
          <Card key={game.id}>
            <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <CardTitle className="text-lg">{when(game.playedAt)}</CardTitle>
                <CardDescription>
                  {game.uploadedBy ? `Uploaded by ${game.uploadedBy.replace(/^Discord:/, "")}` : "Uploaded"}
                  {dup && (
                    <>
                      {" "}· <span className="font-medium text-amber-600">looks like a second upload of the game below</span>
                    </>
                  )}
                </CardDescription>
              </div>
              <div className="flex shrink-0 gap-2">
                <Link href={`/games/${game.id}`}>
                  <Button variant="outline" size="sm">
                    {dup ? "View or delete" : "View"}
                  </Button>
                </Link>
                <Link href={`/games/${game.id}?edit=1`}>
                  <Button size="sm">Enter scores</Button>
                </Link>
              </div>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {game.players.map((p) => {
                const missing = game.missing.includes(p.name);
                return (
                  <Badge key={p.name} variant={missing ? "destructive" : "secondary"}>
                    {p.name}: {missing ? "missing" : p.total}
                  </Badge>
                );
              })}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
