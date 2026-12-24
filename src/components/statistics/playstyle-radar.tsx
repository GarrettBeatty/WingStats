"use client";

import { useEffect, useState } from "react";
import { Legend, PolarAngleAxis, PolarGrid, PolarRadiusAxis, Radar, RadarChart, ResponsiveContainer, Tooltip } from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ScoreBreakdown } from "@/types/wingspan";

const AXES: { key: keyof ScoreBreakdown; label: string }[] = [
  { key: "birds", label: "Birds" },
  { key: "bonus", label: "Bonus" },
  { key: "endOfRound", label: "Round" },
  { key: "eggs", label: "Eggs" },
  { key: "cachedFood", label: "Food" },
  { key: "tuckedCards", label: "Tucked" },
  { key: "nectar", label: "Nectar" },
  { key: "duetTokens", label: "Duet" },
];

interface RatingsResponse {
  players: { id: string; name: string; games: number }[];
  groupAverages: ScoreBreakdown;
}

/**
 * Each axis is a percentage of the group average, so a shape shows where a
 * player over- or under-performs rather than just "birds are worth the most".
 */
export function PlaystyleRadar({ name, averages }: { name: string; averages: ScoreBreakdown }) {
  const [group, setGroup] = useState<RatingsResponse | null>(null);
  const [rival, setRival] = useState("");
  const [rivalAverages, setRivalAverages] = useState<ScoreBreakdown | null>(null);

  useEffect(() => {
    fetch("/api/ratings")
      .then((r) => (r.ok ? (r.json() as Promise<RatingsResponse>) : null))
      .then(setGroup)
      .catch(() => setGroup(null));
  }, []);

  useEffect(() => {
    if (!rival) return;
    let cancelled = false;
    fetch(`/api/players/${encodeURIComponent(rival)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ stats: { categoryAverages: ScoreBreakdown } }>) : null))
      .then((d) => !cancelled && setRivalAverages(d?.stats.categoryAverages ?? null))
      .catch(() => !cancelled && setRivalAverages(null));
    return () => {
      cancelled = true;
    };
  }, [rival]);

  if (!group) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Playstyle</CardTitle>
        </CardHeader>
        <CardContent className="py-8 text-center text-muted-foreground">Loading...</CardContent>
      </Card>
    );
  }

  const g = group.groupAverages;
  const pct = (v: number | undefined, base: number) => (base >= 1 ? Math.round(((v || 0) / base) * 100) : null);
  const axes = AXES.filter((a) => g[a.key] >= 1); // skip categories the group barely scores in
  const shownRival = rival ? rivalAverages : null;
  const data = axes.map((a) => ({
    axis: a.label,
    you: pct(averages[a.key], g[a.key]),
    rival: shownRival ? pct(shownRival[a.key], g[a.key]) : null,
    group: 100,
    raw: { you: averages[a.key] || 0, rival: shownRival?.[a.key] || 0, group: g[a.key] },
  }));
  const others = group.players.filter((p) => p.name.toLowerCase() !== name.toLowerCase() && p.games >= 5);

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle>Playstyle</CardTitle>
          <CardDescription>Each category as % of the group average</CardDescription>
        </div>
        <select
          value={rival}
          onChange={(e) => {
            setRivalAverages(null);
            setRival(e.target.value);
          }}
          className="h-9 rounded-md border bg-background px-2 text-sm"
          aria-label="Compare with another player"
        >
          <option value="">Compare with...</option>
          {others.map((p) => (
            <option key={p.id} value={p.name}>
              {p.name}
            </option>
          ))}
        </select>
      </CardHeader>
      <CardContent>
        <ResponsiveContainer width="100%" height={320}>
          <RadarChart data={data} outerRadius="75%">
            <PolarGrid />
            <PolarAngleAxis dataKey="axis" className="text-xs" />
            <PolarRadiusAxis angle={90} domain={[0, (max: number) => Math.max(150, Math.ceil(max / 25) * 25)]} tick={false} axisLine={false} />
            <Radar name="Group average" dataKey="group" stroke="var(--muted-foreground)" strokeDasharray="4 4" fill="none" isAnimationActive={false} />
            <Radar name={name} dataKey="you" stroke="var(--chart-1)" fill="var(--chart-1)" fillOpacity={0.35} />
            {shownRival && <Radar name={rival} dataKey="rival" stroke="var(--chart-2)" fill="var(--chart-2)" fillOpacity={0.25} />}
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Tooltip
              contentStyle={{ backgroundColor: "var(--card)", border: "1px solid var(--border)", borderRadius: "var(--radius)" }}
              formatter={(value: number, series: string, item) => {
                const raw = (item.payload as (typeof data)[number]).raw;
                const pts = series === name ? raw.you : series === "Group average" ? raw.group : raw.rival;
                return [`${pts.toFixed(1)} pts (${value}%)`, series];
              }}
            />
          </RadarChart>
        </ResponsiveContainer>
      </CardContent>
    </Card>
  );
}
