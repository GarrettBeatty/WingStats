"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

interface Achievement {
  id: string;
  emoji: string;
  name: string;
  description: string;
}

interface Standing {
  balance: number;
  won: number;
  lost: number;
  winRate: number | null;
  profit: number;
  longestStreak: number;
  style: string | null;
  achievements: string[];
  titles: number;
}

/** A player's betting record, if their Discord account has ever bet. */
export function SportsbookCard({ username }: { username: string }) {
  const [data, setData] = useState<{ username: string; standing: Standing | null; achievements: Achievement[] } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/bets?username=${encodeURIComponent(username)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => !cancelled && d && setData({ username, ...(d as { standing: Standing | null; achievements: Achievement[] }) }))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [username]);

  // Data for another player (still loading after navigation) or no betting history: show nothing.
  const s = data?.username === username ? data.standing : null;
  if (!data || !s || s.won + s.lost === 0) return null;
  const unlocked = data.achievements.filter((a) => s.achievements.includes(a.id));

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sportsbook</CardTitle>
        <CardDescription>
          Betting record as <span className="font-medium">{username}</span>. <Link href="/bets" className="underline">All standings</Link>
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
          <span>
            <span className="font-mono font-semibold">{s.balance.toLocaleString()}</span> seeds
          </span>
          <span>
            {s.won}-{s.lost}
            {s.winRate !== null && ` (${Math.round(s.winRate * 100)}%)`}
          </span>
          <span className={s.profit > 0 ? "text-emerald-600" : s.profit < 0 ? "text-rose-600" : ""}>
            {s.profit > 0 ? "+" : ""}
            {s.profit.toLocaleString()} all-time
          </span>
          {s.longestStreak >= 2 && <span>Best streak {s.longestStreak}</span>}
          {s.style && <span className="text-muted-foreground">{s.style}</span>}
          {s.titles > 0 && <span>👑 × {s.titles}</span>}
        </div>
        {unlocked.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {unlocked.map((a) => (
              <li key={a.id} className="rounded-full border px-3 py-1 text-sm" title={a.description}>
                {a.emoji} {a.name}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
