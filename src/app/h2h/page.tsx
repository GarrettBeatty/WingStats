"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const CATEGORY_LABELS: Record<string, string> = {
  birds: "Birds", bonus: "Bonus cards", endOfRound: "Round goals", eggs: "Eggs",
  cachedFood: "Cached food", tuckedCards: "Tucked cards", nectar: "Nectar", duetTokens: "Duet tokens",
};

interface Meeting {
  gameId: string;
  playedAt: string;
  a: number;
  b: number;
  margin?: number;
  playerCount?: number;
}

interface H2HData {
  a: { name: string; rating: number | null };
  b: { name: string; rating: number | null };
  sharedGames: number;
  aWins: number;
  bWins: number;
  ties: number;
  averageScore: { a: number | null; b: number | null };
  averageMargin: number | null;
  winProbability: number | null;
  categories: { category: string; a: number; b: number }[];
  biggestWin: { a: Meeting | null; b: Meeting | null };
  recent: Meeting[];
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

function PlayerSelect({ value, onChange, players, label }: { value: string; onChange: (v: string) => void; players: string[]; label: string }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={label}
      className="h-10 w-full rounded-md border bg-background px-3 text-sm font-medium sm:w-56"
    >
      <option value="">{label}</option>
      {players.map((p) => (
        <option key={p} value={p}>
          {p}
        </option>
      ))}
    </select>
  );
}

function HeadToHead() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const a = searchParams.get("a") ?? "";
  const b = searchParams.get("b") ?? "";

  const [players, setPlayers] = useState<string[]>([]);
  // The last fetched pair; anything else on screen is still loading.
  const [result, setResult] = useState<{ key: string; data: H2HData | null; error: string | null } | null>(null);
  const pairKey = a && b ? `${a}|${b}` : "";
  const current = result && result.key === pairKey ? result : null;
  const data = current?.data ?? null;
  const error = current?.error ?? null;
  const loading = !!pairKey && !current;

  useEffect(() => {
    fetch("/api/ratings")
      .then((r) => r.json() as Promise<{ players: { name: string; games: number }[] }>)
      .then((d) => setPlayers(d.players.filter((p) => p.games >= 3).map((p) => p.name)))
      .catch(() => setPlayers([]));
  }, []);

  useEffect(() => {
    if (!pairKey) return;
    let cancelled = false;
    fetch(`/api/h2h?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`)
      .then(async (r) => {
        const body = (await r.json()) as H2HData & { error?: string };
        if (!r.ok) throw new Error(body.error ?? "Failed to load head-to-head");
        return body;
      })
      .then((d) => !cancelled && setResult({ key: pairKey, data: d, error: null }))
      .catch((e: Error) => !cancelled && setResult({ key: pairKey, data: null, error: e.message }));
    return () => {
      cancelled = true;
    };
  }, [a, b, pairKey]);

  const pick = (key: "a" | "b", value: string) => {
    const next = new URLSearchParams(searchParams.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    router.replace(`${pathname}?${next.toString()}`);
  };

  // A player's own name in the other dropdown can't be picked against themselves.
  const optionsFor = (other: string) => players.filter((p) => p.toLowerCase() !== other.toLowerCase());

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Head-to-Head</h1>
        <p className="text-muted-foreground">Every game two players have played together</p>
      </div>

      <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center">
        <PlayerSelect value={a} onChange={(v) => pick("a", v)} players={optionsFor(b)} label="Pick a player" />
        <span className="text-center text-sm font-semibold text-muted-foreground">vs</span>
        <PlayerSelect value={b} onChange={(v) => pick("b", v)} players={optionsFor(a)} label="Pick an opponent" />
      </div>

      {error && <p className="text-red-500">{error}</p>}
      {loading && <p className="text-muted-foreground">Loading...</p>}

      {data && data.sharedGames === 0 && (
        <Card className="p-8 text-center">
          <CardContent className="text-muted-foreground">
            {data.a.name} and {data.b.name} haven&apos;t played a game together yet.
          </CardContent>
        </Card>
      )}

      {data && data.sharedGames > 0 && <H2HResult data={data} />}
    </div>
  );
}

function H2HResult({ data }: { data: H2HData }) {
  const { a, b } = data;
  const total = data.sharedGames;
  const aPct = (data.aWins / total) * 100;
  const tiePct = (data.ties / total) * 100;
  const leader = data.aWins === data.bWins ? null : data.aWins > data.bWins ? a.name : b.name;

  const cats = [...data.categories]
    .map((c) => ({ ...c, diff: Math.round((c.a - c.b) * 10) / 10 }))
    .sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff));
  const maxDiff = Math.max(...cats.map((c) => Math.abs(c.diff)), 1);

  return (
    <>
      <Card>
        <CardContent className="space-y-4 pt-6">
          <div className="flex items-end justify-between gap-4">
            <div className="min-w-0">
              <Link href={`/players/${encodeURIComponent(a.name)}`} className="block truncate text-lg font-semibold hover:underline">
                {a.name}
              </Link>
              <p className="text-5xl font-black tabular-nums text-[var(--chart-1)]">{data.aWins}</p>
            </div>
            <div className="pb-2 text-center text-sm text-muted-foreground">
              {total} games
              {data.ties > 0 && <div>{data.ties} tied</div>}
            </div>
            <div className="min-w-0 text-right">
              <Link href={`/players/${encodeURIComponent(b.name)}`} className="block truncate text-lg font-semibold hover:underline">
                {b.name}
              </Link>
              <p className="text-5xl font-black tabular-nums text-[var(--chart-2)]">{data.bWins}</p>
            </div>
          </div>
          <div className="flex h-3 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${a.name} ${data.aWins} wins, ${data.ties} ties, ${b.name} ${data.bWins} wins`}>
            <div style={{ width: `${aPct}%`, background: "var(--chart-1)" }} />
            <div style={{ width: `${tiePct}%` }} className="bg-muted-foreground/30" />
            <div className="flex-1" style={{ background: "var(--chart-2)" }} />
          </div>
          <p className="text-sm text-muted-foreground">
            {leader ? (
              <>
                <span className="font-medium text-foreground">{leader}</span> leads the series
                {data.averageMargin !== null && data.averageMargin !== 0 && (
                  <>, and {data.averageMargin > 0 ? a.name : b.name} outscores the other by{" "}
                  <span className="font-medium text-foreground">{Math.abs(data.averageMargin)}</span> points a game on average</>
                )}
                .
              </>
            ) : (
              "Dead even."
            )}
          </p>
        </CardContent>
      </Card>

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Average score together</CardDescription>
          </CardHeader>
          <CardContent className="text-2xl font-bold tabular-nums">
            {data.averageScore.a} <span className="text-base font-normal text-muted-foreground">vs</span> {data.averageScore.b}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Rating</CardDescription>
          </CardHeader>
          <CardContent className="text-2xl font-bold tabular-nums">
            {a.rating ?? "–"} <span className="text-base font-normal text-muted-foreground">vs</span> {b.rating ?? "–"}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Next game prediction</CardDescription>
          </CardHeader>
          <CardContent>
            {data.winProbability !== null ? (
              <p className="text-sm">
                <span className="text-2xl font-bold tabular-nums">{Math.max(data.winProbability, 100 - data.winProbability)}%</span>{" "}
                {data.winProbability >= 50 ? a.name : b.name} wins
              </p>
            ) : (
              <p className="text-muted-foreground">Not enough games</p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Where the games are decided</CardTitle>
          <CardDescription>Average points per category when they play each other, biggest gap first</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {cats.map((c) => {
            const w = (Math.abs(c.diff) / maxDiff) * 50;
            const favorsA = c.diff > 0;
            return (
              <div key={c.category} className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 text-sm">
                <div className="flex items-center justify-end gap-2">
                  <span className="tabular-nums text-muted-foreground">{c.a}</span>
                  <div className="relative h-2 w-full max-w-48">
                    {favorsA && <div className="absolute right-0 h-2 rounded-l-full" style={{ width: `${w * 2}%`, background: "var(--chart-1)" }} />}
                  </div>
                </div>
                <div className="w-24 text-center font-medium">
                  {CATEGORY_LABELS[c.category] ?? c.category}
                  {c.diff !== 0 && <div className="text-xs font-normal text-muted-foreground">+{Math.abs(c.diff)} {favorsA ? a.name : b.name}</div>}
                </div>
                <div className="flex items-center gap-2">
                  <div className="relative h-2 w-full max-w-48">
                    {!favorsA && c.diff !== 0 && <div className="absolute left-0 h-2 rounded-r-full" style={{ width: `${w * 2}%`, background: "var(--chart-2)" }} />}
                  </div>
                  <span className="tabular-nums text-muted-foreground">{c.b}</span>
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        {([["a", a.name], ["b", b.name]] as const).map(([side, name]) => {
          const g = data.biggestWin[side];
          return (
            <Card key={side}>
              <CardHeader className="pb-2">
                <CardDescription>{name}&apos;s biggest win</CardDescription>
              </CardHeader>
              <CardContent>
                {g ? (
                  <Link href={`/games/${g.gameId}`} className="hover:underline">
                    <span className="text-2xl font-bold tabular-nums">+{g.margin}</span>{" "}
                    <span className="text-sm text-muted-foreground">
                      ({side === "a" ? `${g.a}–${g.b}` : `${g.b}–${g.a}`}, {day(g.playedAt)})
                    </span>
                  </Link>
                ) : (
                  <p className="text-muted-foreground">No wins yet</p>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Recent meetings</CardTitle>
        </CardHeader>
        <CardContent className="divide-y">
          {data.recent.map((g) => {
            const winner = g.a > g.b ? "a" : g.b > g.a ? "b" : null;
            return (
              <Link key={g.gameId} href={`/games/${g.gameId}`} className="flex items-center justify-between py-2 text-sm hover:bg-muted/50">
                <span className="text-muted-foreground">
                  {day(g.playedAt)}
                  {g.playerCount && g.playerCount > 2 ? ` · ${g.playerCount} players` : ""}
                </span>
                <span className="tabular-nums">
                  <span className={winner === "a" ? "font-bold" : ""}>{g.a}</span>
                  {" – "}
                  <span className={winner === "b" ? "font-bold" : ""}>{g.b}</span>
                </span>
              </Link>
            );
          })}
        </CardContent>
      </Card>
    </>
  );
}

// useSearchParams needs a Suspense boundary when the page is rendered on the server.
export default function HeadToHeadPage() {
  return (
    <Suspense fallback={<p className="text-muted-foreground">Loading...</p>}>
      <HeadToHead />
    </Suspense>
  );
}
