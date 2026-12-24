"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";

interface WrappedPlayer {
  id: string;
  name: string;
  gamesPlayed: number;
  wins: number;
}

function WrappedIndex() {
  const searchParams = useSearchParams();
  const year = Number(searchParams.get("year")) || new Date().getFullYear();
  const [players, setPlayers] = useState<WrappedPlayer[] | null>(null);
  const [totalGames, setTotalGames] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/wrapped?year=${year}`)
      .then(async (res) => {
        if (!res.ok) throw new Error("Failed to load players");
        const data = (await res.json()) as { players: WrappedPlayer[]; totalGames: number };
        setPlayers(data.players);
        setTotalGames(data.totalGames);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load players"));
  }, [year]);

  return (
    <div className="space-y-8">
      <div className="rounded-3xl bg-gradient-to-br from-emerald-700 via-teal-800 to-sky-900 px-8 py-12 text-white shadow-lg">
        <p className="text-sm font-semibold uppercase tracking-[0.3em] text-emerald-200">Wingspan Wrapped</p>
        <h1 className="mt-3 text-5xl font-black tracking-tight md:text-6xl">{year}</h1>
        <p className="mt-4 max-w-xl text-lg text-emerald-50/90">
          {players
            ? `${totalGames} games, ${players.length} players. Pick yours to see your year in birds.`
            : "Loading the flock..."}
        </p>
      </div>

      {error && <p className="text-red-500">{error}</p>}

      {players && players.length === 0 && (
        <p className="text-muted-foreground">No games recorded in {year}.</p>
      )}

      {players && players.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {players.map((p) => (
            <Link
              key={p.id}
              href={`/wrapped/${encodeURIComponent(p.name)}?year=${year}`}
              className="group rounded-2xl border bg-card p-6 transition hover:-translate-y-0.5 hover:border-emerald-600 hover:shadow-md"
            >
              <p className="text-xl font-bold group-hover:text-emerald-700">{p.name}</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {p.gamesPlayed} {p.gamesPlayed === 1 ? "game" : "games"} · {p.wins} {p.wins === 1 ? "win" : "wins"}
              </p>
              <p className="mt-4 text-sm font-semibold text-emerald-700">See your Wrapped →</p>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

// useSearchParams needs a Suspense boundary when the page is rendered on the server.
export default function WrappedIndexPage() {
  return (
    <Suspense fallback={<p className="text-muted-foreground">Loading the flock...</p>}>
      <WrappedIndex />
    </Suspense>
  );
}
