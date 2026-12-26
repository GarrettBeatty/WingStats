"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const START_BALANCE = 1000;

interface Achievement {
  id: string;
  emoji: string;
  name: string;
  description: string;
}

interface Standing {
  username: string;
  balance: number;
  net: number;
  bets: number;
  won: number;
  lost: number;
  open: number;
  winRate: number | null;
  profit: number;
  biggestWin: number;
  longestStreak: number;
  currentStreak: number;
  style: string | null;
  achievements: string[];
  titles: number;
}

interface Season {
  season: string;
  label: string;
  endsAt: string;
}

interface PastSeason {
  season: string;
  label: string;
  champion: string | null;
  balance: number | null;
  standings: { username: string; balance: number }[];
}

interface FutureSelection {
  id: string;
  label: string;
  probability: number;
}

interface FutureBet {
  id: number;
  username: string;
  label: string;
  marketTitle: string;
  probability: number;
  stake: number;
  payout: number;
  status: "open" | "won" | "lost";
}

interface Futures {
  label: string;
  endsAt: string;
  markets: { id: string; title: string; subtitle: string; selections: FutureSelection[] }[];
  bets: FutureBet[];
}

interface TableSummary {
  id: number;
  createdAt: string;
  createdBy: string;
  locked: boolean;
  status: "open" | "settled" | "void";
  board: { players: { name: string }[] };
  bets: { stake: number; status: string }[];
  challenges: { stake: number; status: string }[];
  pots: { lobbyId: number; total: number }[];
}

interface OpenChallenge {
  id: number;
  kind: "table" | "duel" | "future";
  challenger: string;
  opponent: string;
  label: string;
  marketTitle: string;
  stake: number;
  status: "pending" | "accepted";
}

const american = (p: number) => {
  const q = Math.min(Math.max(p, 0.01), 0.99);
  return q >= 0.5 ? `-${Math.round((100 * q) / (1 - q))}` : `+${Math.round((100 * (1 - q)) / q)}`;
};

const signed = (n: number) => `${n > 0 ? "+" : ""}${n.toLocaleString()}`;
const tone = (n: number) => (n > 0 ? "text-emerald-600" : n < 0 ? "text-rose-600" : "");

function daysLeft(iso: string) {
  const days = Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000);
  return days <= 1 ? "ends today" : `${days} days left`;
}

export default function BetsPage() {
  const [data, setData] = useState<{
    standings: Standing[];
    achievements: Achievement[];
    season: Season;
    past: PastSeason[];
    futures: Futures;
    tables: TableSummary[];
    challenges: OpenChallenge[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const json = <T,>(url: string) =>
      fetch(url).then((r) => {
        if (!r.ok) throw new Error(url);
        return r.json() as Promise<T>;
      });
    Promise.all([
      json<{ standings: Standing[]; achievements: Achievement[]; season: Season }>("/api/bets"),
      json<{ past: PastSeason[] }>("/api/seasons"),
      json<Futures>("/api/futures"),
      json<{ tables: TableSummary[] }>("/api/tables?recent=1"),
      json<{ challenges: OpenChallenge[] }>("/api/challenges"),
    ])
      .then(([b, s, f, t, c]) => setData({ ...b, past: s.past, futures: f, tables: t.tables, challenges: c.challenges }))
      .catch(() => setError("Failed to load bets"));
  }, []);

  const emoji = new Map((data?.achievements ?? []).map((a) => [a.id, a]));
  const rows = (data?.standings ?? []).filter((s) => s.bets > 0 || s.balance !== START_BALANCE);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Seeds</h1>
        <p className="text-muted-foreground">
          Play-money betting on the <Link href="/odds" className="underline">sportsbook board</Link>. Start a game with{" "}
          <code>/play</code> in Discord, with a stake if you want the top scorer to take a pot, and bet with <code>/bet</code> or the buttons.
          Bets settle when the scoresheet is uploaded.
        </p>
      </div>

      {error && <p className="text-red-500">{error}</p>}

      <Card>
        <CardHeader>
          <CardTitle>{data ? `${data.season.label} season` : "Standings"}</CardTitle>
          <CardDescription>
            {data
              ? `Everyone starts the month with ${START_BALANCE.toLocaleString()} seeds; most seeds at the end is champion. ${daysLeft(data.season.endsAt)}.`
              : "Loading..."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!data ? null : rows.length === 0 ? (
            <p className="text-muted-foreground">Nobody has bet this month yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">#</TableHead>
                  <TableHead>Bettor</TableHead>
                  <TableHead className="text-right">Seeds</TableHead>
                  <TableHead className="text-right">This month</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">Record</TableHead>
                  <TableHead className="hidden text-right md:table-cell">All-time</TableHead>
                  <TableHead className="hidden text-right md:table-cell">Best streak</TableHead>
                  <TableHead className="hidden lg:table-cell">Style</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((s, i) => (
                  <TableRow key={s.username}>
                    <TableCell>{i + 1}</TableCell>
                    <TableCell>
                      <span className="font-medium">{s.username}</span>{" "}
                      {s.achievements.map((a) => (
                        <span key={a} title={`${emoji.get(a)?.name}: ${emoji.get(a)?.description}`}>
                          {emoji.get(a)?.emoji}
                        </span>
                      ))}
                      {s.currentStreak >= 3 && <span className="ml-1 text-xs text-orange-600">🔥{s.currentStreak}</span>}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{s.balance.toLocaleString()}</TableCell>
                    <TableCell className={`text-right font-mono tabular-nums ${tone(s.net)}`}>{signed(s.net)}</TableCell>
                    <TableCell className="hidden text-right tabular-nums sm:table-cell">
                      {s.won}-{s.lost}
                      {s.winRate !== null && <span className="text-muted-foreground"> · {Math.round(s.winRate * 100)}%</span>}
                      {s.open > 0 && <span className="text-muted-foreground"> ({s.open} open)</span>}
                    </TableCell>
                    <TableCell className={`hidden text-right font-mono tabular-nums md:table-cell ${tone(s.profit)}`}>{signed(s.profit)}</TableCell>
                    <TableCell className="hidden text-right tabular-nums md:table-cell">{s.longestStreak || "–"}</TableCell>
                    <TableCell className="hidden text-muted-foreground lg:table-cell">{s.style ?? "–"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            All-time is profit on every settled bet, future and pot, across seasons. Broke? <code>/bailout</code> gets you back
            to 100 once a day.
          </p>
        </CardContent>
      </Card>

      {data && data.futures.markets.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>{data.futures.label} futures</CardTitle>
            <CardDescription>
              Month-long bets, priced from everyone&apos;s pace so far. Bet with <code>/bet</code> in Discord (search
              &quot;futures&quot;). Settles at month&apos;s end, {daysLeft(data.futures.endsAt)}.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-3">
            {data.futures.markets.map((m) => (
              <div key={m.id} className="rounded-lg border p-3">
                <p className="font-medium">{m.title}</p>
                <p className="mb-2 text-xs text-muted-foreground">{m.subtitle}</p>
                <ul className="space-y-1 text-sm">
                  {m.selections.map((s) => (
                    <li key={s.id} className="flex justify-between gap-2">
                      <span className="truncate">{s.label}</span>
                      <span className="shrink-0 font-mono tabular-nums">{american(s.probability)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {data.futures.bets.length > 0 && (
              <div className="md:col-span-3">
                <p className="mb-1 text-sm font-medium">Futures bets this month</p>
                <ul className="space-y-1 text-sm text-muted-foreground">
                  {data.futures.bets.map((b) => (
                    <li key={b.id}>
                      <span className="text-foreground">{b.username}</span>: {b.marketTitle}, {b.label} at {american(b.probability)},{" "}
                      {b.status === "open" ? `${b.stake} to win ${b.payout}` : b.status === "won" ? `won ${b.payout - b.stake}` : `lost ${b.stake}`}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {data && data.challenges.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Open challenges</CardTitle>
            <CardDescription>Duels settle on the next game both players are in; futures challenges when the month ends.</CardDescription>
          </CardHeader>
          <CardContent className="divide-y">
            {data.challenges.map((c) => (
              <div key={c.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-sm">
                <span>
                  ⚔️ <span className="font-medium">{c.challenger}</span> vs <span className="font-medium">{c.opponent}</span>
                  <span className="text-muted-foreground">
                    {" "}
                    · {c.kind === "duel" ? "next game together" : `${c.marketTitle}: ${c.label}`}
                  </span>
                </span>
                <span className="text-muted-foreground">
                  {c.stake * 2} seeds · {c.status === "pending" ? `waiting on ${c.opponent}` : "on"}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Recent tables</CardTitle>
            <CardDescription>Odds freeze when the table opens, then move as bets come in.</CardDescription>
          </CardHeader>
          <CardContent className="divide-y">
            {!data ? (
              <p className="text-muted-foreground">Loading...</p>
            ) : data.tables.length === 0 ? (
              <p className="text-muted-foreground">No tables yet.</p>
            ) : (
              data.tables.map((t) => {
                const staked = t.bets.reduce((s, b) => s + b.stake, 0);
                const duels = t.challenges.filter((c) => c.status === "accepted" || c.status === "settled").length;
                const pot = t.pots.reduce((s, p) => s + p.total, 0);
                const state = t.status === "settled" ? "settled" : t.status === "void" ? "void" : t.locked ? "locked" : "taking bets";
                return (
                  <Link key={t.id} href={`/odds?table=${t.id}`} className="flex items-center justify-between gap-3 py-2 text-sm hover:bg-muted/50">
                    <span className="min-w-0 truncate">
                      <span className="font-medium">#{t.id}</span> {t.board.players.map((p) => p.name).join(" vs ")}
                    </span>
                    <span className="shrink-0 text-muted-foreground">
                      {t.bets.length} {t.bets.length === 1 ? "bet" : "bets"}
                      {duels > 0 && ` · ${duels} ⚔️`} · {staked} seeds
                      {pot > 0 && ` · ${pot} pot`} · {state}
                    </span>
                  </Link>
                );
              })
            )}
          </CardContent>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Champions</CardTitle>
              <CardDescription>Most seeds when the month ended.</CardDescription>
            </CardHeader>
            <CardContent>
              {!data ? null : data.past.length === 0 ? (
                <p className="text-sm text-muted-foreground">The first champion is crowned when {data.season.label} ends.</p>
              ) : (
                <ul className="space-y-1 text-sm">
                  {data.past.map((p) => (
                    <li key={p.season} className="flex justify-between gap-2">
                      <span className="text-muted-foreground">{p.label}</span>
                      <span>{p.champion ? <>👑 <span className="font-medium">{p.champion}</span> {p.balance?.toLocaleString()}</> : "No bets"}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Achievements</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="grid gap-2 text-sm sm:grid-cols-2">
                {(data?.achievements ?? []).map((a) => {
                  const holders = (data?.standings ?? []).filter((s) => s.achievements.includes(a.id)).map((s) => s.username);
                  return (
                    <li key={a.id}>
                      <span className="mr-1">{a.emoji}</span>
                      <span className="font-medium">{a.name}</span>
                      <span className="text-muted-foreground">: {a.description}</span>
                      {holders.length > 0 && <span className="block text-xs text-muted-foreground">{holders.join(", ")}</span>}
                    </li>
                  );
                })}
              </ul>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
