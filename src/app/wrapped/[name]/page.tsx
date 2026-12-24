"use client";

import { Suspense, use, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { ScoreBreakdown } from "@/types/wingspan";
import type { WrappedGameRef, WrappedRival, WrappedSummary } from "@/lib/wrapped";
import { CATEGORIES, CATEGORY_LABELS } from "@/lib/wrapped";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { month: "long", day: "numeric", timeZone: "UTC" });
const ordinal = (n: number) => {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
};

function Slide({ gradient, eyebrow, children }: { gradient: string; eyebrow: string; children: React.ReactNode }) {
  return (
    <section className={`rounded-3xl bg-gradient-to-br ${gradient} px-6 py-10 text-white shadow-lg md:px-10 md:py-14`}>
      <p className="text-xs font-semibold uppercase tracking-[0.3em] text-white/70">{eyebrow}</p>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Big({ children }: { children: React.ReactNode }) {
  return <p className="text-4xl font-black leading-none tracking-tight sm:text-6xl md:text-8xl">{children}</p>;
}

function GameLine({ game, label }: { game: WrappedGameRef; label: string }) {
  return (
    <Link href={`/games/${game.id}`} className="block rounded-2xl bg-white/10 p-5 transition hover:bg-white/20">
      <p className="text-sm text-white/70">{label} · {fmtDate(game.playedAt)}</p>
      <p className="mt-1 text-4xl font-black">{game.score} pts</p>
      <p className="mt-2 text-sm text-white/80">
        {game.opponents.length
          ? `vs ${game.opponents.map((o) => `${o.name} (${o.score})`).join(", ")}`
          : "Solo game"}
      </p>
    </Link>
  );
}

function RivalCard({ title, rival, line, empty }: { title: string; rival: WrappedRival | null; line: (r: WrappedRival) => string; empty: string }) {
  return (
    <div className="rounded-2xl bg-white/10 p-5">
      <p className="text-sm text-white/70">{title}</p>
      {rival ? (
        <>
          <p className="mt-1 truncate text-2xl font-black md:text-3xl" title={rival.name}>{rival.name}</p>
          <p className="mt-2 text-sm text-white/80">{line(rival)}</p>
        </>
      ) : (
        <p className="mt-1 text-lg text-white/70">{empty}</p>
      )}
    </div>
  );
}

function WrappedPlayer({ name }: { name: string }) {
  const searchParams = useSearchParams();
  const year = Number(searchParams.get("year")) || new Date().getFullYear();
  const [data, setData] = useState<WrappedSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/wrapped/${encodeURIComponent(decodeURIComponent(name))}?year=${year}`)
      .then(async (res) => {
        const body = (await res.json()) as WrappedSummary & { error?: string };
        if (!res.ok) throw new Error(body.error || "Failed to load Wrapped");
        setData(body);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load Wrapped"));
  }, [name, year]);

  if (error) {
    return (
      <div className="space-y-4">
        <p className="text-red-500">{error}</p>
        <Link href={`/wrapped?year=${year}`} className="text-emerald-700 underline">Pick another player</Link>
      </div>
    );
  }
  if (!data) return <p className="text-muted-foreground">Unwrapping your year...</p>;

  const maxMonth = Math.max(...data.monthly.map((m) => m.games), 1);
  // Each category is scaled on its own so small ones stay readable next to birds.
  const catScale = (c: keyof ScoreBreakdown) => Math.max(data.categoryAverages[c], data.groupCategoryAverages[c], 1) * 1.25;
  const lift = Math.round(data.signatureLift * 100);

  return (
    <div className="mx-auto max-w-3xl space-y-6 pb-12">
      <Link href={`/wrapped?year=${year}`} className="text-sm text-muted-foreground hover:text-foreground">← All players</Link>

      <Slide gradient="from-emerald-700 via-teal-800 to-sky-900" eyebrow={`Wingspan Wrapped ${data.year}`}>
        <h1 className="break-all text-4xl font-black tracking-tight md:text-6xl">{data.name}</h1>
        {data.wingspanNames.length > 1 && (
          <p className="mt-2 text-white/70">a.k.a. {data.wingspanNames.join(", ")}</p>
        )}
        <div className="mt-10 grid grid-cols-3 gap-4">
          <div><Big>{data.gamesPlayed}</Big><p className="mt-2 text-white/80">games</p></div>
          <div><Big>{data.wins}</Big><p className="mt-2 text-white/80">wins</p></div>
          <div><Big>{data.winRate}%</Big><p className="mt-2 text-white/80">win rate</p></div>
        </div>
        <p className="mt-8 text-lg text-white/90">
          You scored <span className="font-bold">{data.totalPoints.toLocaleString()}</span> points this year,
          averaging <span className="font-bold">{data.averageScore}</span> a game.
        </p>
      </Slide>

      <Slide gradient="from-amber-500 via-orange-600 to-rose-700" eyebrow="Your playstyle">
        <p className="text-lg text-white/80">You are...</p>
        <p className="mt-2 text-4xl font-black tracking-tight sm:text-5xl md:text-7xl">{data.archetype.title}</p>
        <p className="mt-4 text-xl text-white/90">{data.archetype.blurb}</p>
        <p className="mt-6 text-white/80">
          You averaged <span className="font-bold">{data.categoryAverages[data.signatureCategory]}</span> points from{" "}
          {CATEGORY_LABELS[data.signatureCategory].toLowerCase()}
          {lift > 0 ? <>, <span className="font-bold">{lift}% more</span> than the group.</> : "."}
        </p>
      </Slide>

      <Slide gradient="from-sky-700 via-indigo-800 to-violet-900" eyebrow="Where your points came from">
        <div className="space-y-3">
          {CATEGORIES.filter((c) => data.categoryAverages[c] > 0 || data.groupCategoryAverages[c] > 0).map((c: keyof ScoreBreakdown) => (
            <div key={c}>
              <div className="flex justify-between text-sm">
                <span className={c === data.signatureCategory ? "font-bold" : "text-white/80"}>{CATEGORY_LABELS[c]}</span>
                <span>
                  <span className="font-bold">{data.categoryAverages[c]}</span>
                  <span className="text-white/60"> vs {data.groupCategoryAverages[c]} group</span>
                </span>
              </div>
              <div className="relative mt-1 h-3 rounded-full bg-white/10">
                <div className="absolute inset-y-0 left-0 rounded-full bg-white" style={{ width: `${(data.categoryAverages[c] / catScale(c)) * 100}%` }} />
                <div className="absolute inset-y-[-3px] w-0.5 bg-amber-300" style={{ left: `${(data.groupCategoryAverages[c] / catScale(c)) * 100}%` }} />
              </div>
            </div>
          ))}
        </div>
        <p className="mt-4 text-xs text-white/60">White bar: your average per game. Yellow tick: group average. Each row has its own scale.</p>
      </Slide>

      <Slide gradient="from-lime-600 via-emerald-700 to-teal-900" eyebrow="Peaks and valleys">
        <div className="grid gap-4 md:grid-cols-2">
          <GameLine game={data.bestGame} label="Best game" />
          <GameLine game={data.worstGame} label="Toughest game" />
        </div>
        <div className="mt-4 rounded-2xl bg-white/10 p-5">
          <p className="text-sm text-white/70">Standout moment · {fmtDate(data.bestCategoryGame.playedAt)}</p>
          <p className="mt-1 text-2xl font-black">
            {data.bestCategoryGame.points} points from {CATEGORY_LABELS[data.bestCategoryGame.category].toLowerCase()} in one game
          </p>
        </div>
      </Slide>

      <Slide gradient="from-rose-600 via-fuchsia-700 to-purple-900" eyebrow="Your flock">
        <div className="grid gap-4 md:grid-cols-3">
          <RivalCard title="Nemesis" rival={data.nemesis} line={(r) => `Beat you ${r.losses} of ${r.sharedGames} games`} empty="Nobody has a winning record against you" />
          <RivalCard title="Favorite victim" rival={data.favoriteVictim} line={(r) => `You won ${r.wins} of ${r.sharedGames} games`} empty="No winning record against anyone yet" />
          <RivalCard title="Flock mate" rival={data.flockMate} line={(r) => `${r.sharedGames} games together, ${r.wins}–${r.losses}`} empty="No games with others yet" />
        </div>
      </Slide>

      <Slide gradient="from-cyan-600 via-sky-700 to-blue-900" eyebrow="Your rhythm">
        <div className="flex h-48 gap-1.5">
          {data.monthly.map((m) => (
            <div key={m.month} className="flex h-full flex-1 flex-col items-center gap-1">
              <div className="flex w-full flex-1 flex-col justify-end">
                <span className="mb-1 text-center text-xs text-white/70">{m.games || ""}</span>
                <div
                  className={`w-full rounded-t-md ${m.month === data.busiestMonth.month ? "bg-amber-300" : "bg-white/70"}`}
                  style={{ height: `${(m.games / maxMonth) * 100}%`, minHeight: m.games ? 4 : 0 }}
                />
              </div>
              <span className="text-xs text-white/70">{MONTHS[m.month]}</span>
            </div>
          ))}
        </div>
        <p className="mt-6 text-lg">
          <span className="font-bold">{MONTH_NAMES[data.busiestMonth.month]}</span> was your busiest month with{" "}
          {data.busiestMonth.games} games, and <span className="font-bold">{WEEKDAYS[data.favoriteWeekday.day]}</span> were game night.
        </p>
      </Slide>

      <Slide gradient="from-yellow-500 via-amber-600 to-orange-800" eyebrow="Highlights">
        <div className="grid gap-4 md:grid-cols-3">
          <div className="rounded-2xl bg-white/10 p-5">
            <p className="text-sm text-white/70">Longest win streak</p>
            <p className="mt-1 text-4xl font-black">{data.longestWinStreak}</p>
          </div>
          <div className="rounded-2xl bg-white/10 p-5">
            <p className="text-sm text-white/70">Closest win</p>
            <p className="mt-1 text-4xl font-black">{data.closestWin ? `+${data.closestWin.margin}` : "—"}</p>
            {data.closestWin && <p className="mt-1 text-sm text-white/80">{fmtDate(data.closestWin.playedAt)}</p>}
          </div>
          <div className="rounded-2xl bg-white/10 p-5">
            <p className="text-sm text-white/70">Biggest blowout</p>
            <p className="mt-1 text-4xl font-black">{data.biggestWin ? `+${data.biggestWin.margin}` : "—"}</p>
            {data.biggestWin && <p className="mt-1 text-sm text-white/80">{fmtDate(data.biggestWin.playedAt)}</p>}
          </div>
        </div>
        {data.ranks.averageScore && data.ranks.wins && (
          <p className="mt-6 text-lg">
            Among {data.ranks.players} regulars you finished <span className="font-bold">{ordinal(data.ranks.averageScore)}</span> in
            average score and <span className="font-bold">{ordinal(data.ranks.wins)}</span> in wins.
          </p>
        )}
      </Slide>
    </div>
  );
}

// useSearchParams needs a Suspense boundary when the page is rendered on the server.
export default function WrappedPlayerPage({ params }: { params: Promise<{ name: string }> }) {
  const { name } = use(params);
  return (
    <Suspense fallback={<p className="text-muted-foreground">Unwrapping your year...</p>}>
      <WrappedPlayer name={name} />
    </Suspense>
  );
}
