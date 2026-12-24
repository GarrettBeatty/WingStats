"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

const MAX_PLAYERS = 5;

interface RosterPlayer {
  name: string;
  rating: number;
  games: number;
  provisional: boolean;
}

interface OddsPlayer extends RosterPlayer {
  winChance: number;
  together: { wins: number; averageScore: number } | null;
}

interface OddsData {
  players: OddsPlayer[];
  sameTableGames: number;
  lastPlayed: string | null;
}

const COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-4)", "var(--chart-3)", "var(--chart-5)"];

function MatchupOdds() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const selected = (searchParams.get("players") ?? "").split(",").filter(Boolean);
  const key = selected.join(",");

  const [roster, setRoster] = useState<RosterPlayer[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [result, setResult] = useState<{ key: string; data: OddsData | null; error: string | null } | null>(null);

  useEffect(() => {
    fetch("/api/ratings")
      .then((r) => r.json() as Promise<{ players: RosterPlayer[] }>)
      .then((d) => setRoster(d.players))
      .catch(() => setRoster([]));
  }, []);

  useEffect(() => {
    if (selected.length < 2) return;
    let cancelled = false;
    fetch(`/api/odds?players=${encodeURIComponent(key)}`)
      .then(async (r) => {
        const body = (await r.json()) as OddsData & { error?: string };
        if (!r.ok) throw new Error(body.error ?? "Failed to compute odds");
        return body;
      })
      .then((d) => !cancelled && setResult({ key, data: d, error: null }))
      .catch((e: Error) => !cancelled && setResult({ key, data: null, error: e.message }));
    return () => {
      cancelled = true;
    };
    // `selected` is derived from `key`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const current = selected.length >= 2 && result?.key === key ? result : null;

  const toggle = (name: string) => {
    const isOn = selected.includes(name);
    if (!isOn && selected.length >= MAX_PLAYERS) return;
    const next = isOn ? selected.filter((n) => n !== name) : [...selected, name];
    router.replace(next.length ? `${pathname}?players=${next.map(encodeURIComponent).join(",")}` : pathname, { scroll: false });
  };

  // Regulars first; occasional players behind "show everyone".
  const regulars = roster.filter((p) => !p.provisional);
  const visible = showAll ? roster : regulars.concat(roster.filter((p) => p.provisional && selected.includes(p.name)));
  const hidden = roster.length - visible.length;
  const colorOf = (name: string) => COLORS[Math.max(selected.indexOf(name), 0) % COLORS.length];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Matchup Odds</h1>
        <p className="text-muted-foreground">Who&apos;s playing tonight? Pick 2–5 players to see each one&apos;s chance to win.</p>
      </div>

      <Card>
        <CardContent className="space-y-3 pt-6">
          <div className="flex flex-wrap gap-2">
            {visible.map((p) => {
              const on = selected.includes(p.name);
              const full = !on && selected.length >= MAX_PLAYERS;
              return (
                <button
                  key={p.name}
                  type="button"
                  onClick={() => toggle(p.name)}
                  disabled={full}
                  aria-pressed={on}
                  className={cn(
                    "rounded-full border px-3 py-1.5 text-sm transition-colors",
                    on ? "border-transparent font-medium text-white" : "hover:bg-muted",
                    full && "cursor-not-allowed opacity-40",
                  )}
                  style={on ? { background: colorOf(p.name) } : undefined}
                >
                  {p.name}
                  <span className={cn("ml-1.5 text-xs", on ? "text-white/80" : "text-muted-foreground")}>{p.rating}</span>
                </button>
              );
            })}
            {hidden > 0 && (
              <button type="button" onClick={() => setShowAll(true)} className="px-2 text-sm text-muted-foreground hover:underline">
                + {hidden} occasional {hidden === 1 ? "player" : "players"}
              </button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {selected.length < 2
              ? "Tap players to seat them."
              : selected.length >= MAX_PLAYERS
                ? "Table's full: Wingspan seats 5."
                : `${selected.length} seated.`}
          </p>
        </CardContent>
      </Card>

      {current?.error && <p className="text-red-500">{current.error}</p>}
      {selected.length >= 2 && !current && <p className="text-muted-foreground">Crunching the numbers...</p>}
      {current?.data && <OddsResult data={current.data} colorOf={colorOf} />}
    </div>
  );
}

function OddsResult({ data, colorOf }: { data: OddsData; colorOf: (name: string) => string }) {
  const [fav, ...rest] = data.players;
  const evenOdds = 100 / data.players.length;
  const anyProvisional = data.players.some((p) => p.provisional);
  const h2hHref =
    data.players.length === 2
      ? `/h2h?a=${encodeURIComponent(data.players[0].name)}&b=${encodeURIComponent(data.players[1].name)}`
      : null;

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            {fav.name} is the favorite at {fav.winChance}%
          </CardTitle>
          <CardDescription>
            {rest.length === 1
              ? `${rest[0].name} wins about ${Math.round(rest[0].winChance / 10)} in 10.`
              : `An even split would be ${Math.round(evenOdds)}% each.`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex h-4 overflow-hidden rounded-full" role="img" aria-label={data.players.map((p) => `${p.name} ${p.winChance}%`).join(", ")}>
            {data.players.map((p) => (
              <div key={p.name} style={{ width: `${p.winChance}%`, background: colorOf(p.name) }} />
            ))}
          </div>

          <div className="space-y-3">
            {data.players.map((p) => (
              <div key={p.name} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: colorOf(p.name) }} />
                  <Link href={`/players/${encodeURIComponent(p.name)}`} className="truncate font-medium hover:underline">
                    {p.name}
                  </Link>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {p.rating}
                    {p.provisional && "?"}
                  </span>
                </div>
                <span className="text-2xl font-bold tabular-nums">{p.winChance}%</span>
              </div>
            ))}
          </div>

          {anyProvisional && (
            <p className="text-xs text-muted-foreground">
              ? = fewer than 10 games, so that rating is still settling and the odds are rougher.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>This exact table</CardTitle>
          <CardDescription>
            {data.sameTableGames === 0
              ? "These players haven't played a game with exactly this lineup yet."
              : `Played ${data.sameTableGames} ${data.sameTableGames === 1 ? "time" : "times"}, most recently ${new Date(data.lastPlayed!).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}.`}
          </CardDescription>
        </CardHeader>
        {data.sameTableGames > 0 && (
          <CardContent>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {data.players.map((p) => (
                <div key={p.name} className="rounded-lg border p-3">
                  <p className="truncate text-sm font-medium">{p.name}</p>
                  <p className="text-xl font-bold tabular-nums">
                    {p.together!.wins} <span className="text-sm font-normal text-muted-foreground">{p.together!.wins === 1 ? "win" : "wins"}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {Math.round((p.together!.wins / data.sameTableGames) * 100)}% actual vs {p.winChance}% predicted · avg {p.together!.averageScore}
                  </p>
                </div>
              ))}
            </div>
          </CardContent>
        )}
      </Card>

      <p className="text-xs text-muted-foreground">
        Odds come from Elo ratings: each player&apos;s chance is their share of the table&apos;s combined strength, so
        the gap between ratings matters, not just the order.
        {h2hHref && (
          <>
            {" "}
            <Link href={h2hHref} className="underline">
              See their full head-to-head →
            </Link>
          </>
        )}
      </p>
    </>
  );
}

// useSearchParams needs a Suspense boundary when the page is rendered on the server.
export default function MatchupOddsPage() {
  return (
    <Suspense fallback={<p className="text-muted-foreground">Loading...</p>}>
      <MatchupOdds />
    </Suspense>
  );
}
