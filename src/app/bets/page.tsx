"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const START_BALANCE = 1000;

interface Standing {
  username: string;
  balance: number;
  bets: number;
  won: number;
  lost: number;
  open: number;
  biggestWin: number;
}

interface TableSummary {
  id: number;
  createdAt: string;
  createdBy: string;
  locked: boolean;
  status: "open" | "settled" | "void";
  board: { players: { name: string }[] };
  bets: { stake: number; status: string }[];
}

export default function BetsPage() {
  const [standings, setStandings] = useState<Standing[] | null>(null);
  const [tables, setTables] = useState<TableSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      fetch("/api/bets").then((r) => r.json() as Promise<{ standings: Standing[] }>),
      fetch("/api/tables?recent=1").then((r) => r.json() as Promise<{ tables: TableSummary[] }>),
    ])
      .then(([s, t]) => {
        setStandings(s.standings);
        setTables(t.tables);
      })
      .catch(() => setError("Failed to load bets"));
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Seeds</h1>
        <p className="text-muted-foreground">
          Play-money betting on the <Link href="/odds" className="underline">sportsbook board</Link>. Everyone starts with{" "}
          {START_BALANCE.toLocaleString()} seeds. Start a game with <code>/startgame</code> in Discord and bet with <code>/bet</code>;
          bets settle when the scoresheet is uploaded.
        </p>
      </div>

      {error && <p className="text-red-500">{error}</p>}

      <Card>
        <CardHeader>
          <CardTitle>Standings</CardTitle>
        </CardHeader>
        <CardContent>
          {!standings ? (
            <p className="text-muted-foreground">Loading...</p>
          ) : standings.length === 0 ? (
            <p className="text-muted-foreground">Nobody has placed a bet yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-12">#</TableHead>
                  <TableHead>Bettor</TableHead>
                  <TableHead className="text-right">Seeds</TableHead>
                  <TableHead className="text-right">Net</TableHead>
                  <TableHead className="text-right">Record</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">Biggest win</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {standings.map((s, i) => {
                  const net = s.balance - START_BALANCE;
                  return (
                    <TableRow key={s.username}>
                      <TableCell>{i + 1}</TableCell>
                      <TableCell className="font-medium">{s.username}</TableCell>
                      <TableCell className="text-right font-mono tabular-nums">{s.balance.toLocaleString()}</TableCell>
                      <TableCell className={`text-right font-mono tabular-nums ${net > 0 ? "text-emerald-600" : net < 0 ? "text-rose-600" : ""}`}>
                        {net > 0 ? "+" : ""}
                        {net.toLocaleString()}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {s.won}-{s.lost}
                        {s.open > 0 && <span className="text-muted-foreground"> ({s.open} open)</span>}
                      </TableCell>
                      <TableCell className="hidden text-right tabular-nums sm:table-cell">
                        {s.biggestWin > 0 ? `+${s.biggestWin.toLocaleString()}` : "–"}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            Net counts from the {START_BALANCE.toLocaleString()}-seed start, so a <code>/bailout</code> shows up as a smaller loss.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent tables</CardTitle>
          <CardDescription>Each table&apos;s board was frozen when it opened.</CardDescription>
        </CardHeader>
        <CardContent className="divide-y">
          {!tables ? (
            <p className="text-muted-foreground">Loading...</p>
          ) : tables.length === 0 ? (
            <p className="text-muted-foreground">No tables yet.</p>
          ) : (
            tables.map((t) => {
              const staked = t.bets.reduce((s, b) => s + b.stake, 0);
              const state =
                t.status === "settled" ? "settled" : t.status === "void" ? "void" : t.locked ? "locked" : "taking bets";
              return (
                <Link key={t.id} href={`/odds?table=${t.id}`} className="flex items-center justify-between gap-3 py-2 text-sm hover:bg-muted/50">
                  <span className="min-w-0 truncate">
                    <span className="font-medium">#{t.id}</span> {t.board.players.map((p) => p.name).join(" vs ")}
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {t.bets.length} {t.bets.length === 1 ? "bet" : "bets"} · {staked} seeds · {state}
                  </span>
                </Link>
              );
            })
          )}
        </CardContent>
      </Card>
    </div>
  );
}
