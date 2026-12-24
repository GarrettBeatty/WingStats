import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export interface SpreadRow {
  id: string;
  name: string;
  games: number;
  min: number;
  p25: number;
  median: number;
  p75: number;
  max: number;
  stdDev: number;
}

/** Box plot per player: whiskers min–max, box the middle half, tick the median. */
export function ScoreSpread({ rows }: { rows: SpreadRow[] }) {
  if (rows.length === 0) return null;
  const lo = Math.floor(Math.min(...rows.map((r) => r.min)) / 10) * 10;
  const hi = Math.ceil(Math.max(...rows.map((r) => r.max)) / 10) * 10;
  const x = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;
  const ticks = Array.from({ length: Math.floor((hi - lo) / 20) + 1 }, (_, i) => lo + i * 20);
  const steadiest = [...rows].sort((a, b) => a.stdDev - b.stdDev)[0];
  const swingiest = [...rows].sort((a, b) => b.stdDev - a.stdDev)[0];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Score Spread</CardTitle>
        <CardDescription>
          Box: middle half of each player&apos;s games · line: median · whiskers: lowest to highest.
          {rows.length > 1 && (
            <> Steadiest: <span className="font-medium text-foreground">{steadiest.name}</span> (±{steadiest.stdDev}); swingiest: <span className="font-medium text-foreground">{swingiest.name}</span> (±{swingiest.stdDev}).</>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {rows.map((r) => (
          <div key={r.id} className="grid grid-cols-[minmax(0,8rem)_1fr] items-center gap-3 text-sm sm:grid-cols-[10rem_1fr]">
            <Link href={`/players/${encodeURIComponent(r.name)}`} className="truncate hover:underline" title={`${r.name}: ${r.games} games`}>
              {r.name}
            </Link>
            <div
              className="relative h-6"
              title={`min ${r.min} · 25% ${r.p25} · median ${r.median} · 75% ${r.p75} · max ${r.max}`}
            >
              <div className="absolute top-1/2 h-px bg-muted-foreground/50" style={{ left: x(r.min), width: `calc(${x(r.max)} - ${x(r.min)})` }} />
              <div className="absolute top-1.5 h-3 w-px bg-muted-foreground/50" style={{ left: x(r.min) }} />
              <div className="absolute top-1.5 h-3 w-px bg-muted-foreground/50" style={{ left: x(r.max) }} />
              <div
                className="absolute top-0.5 h-5 rounded-sm"
                style={{ left: x(r.p25), width: `calc(${x(r.p75)} - ${x(r.p25)})`, background: "color-mix(in oklch, var(--chart-2) 45%, transparent)" }}
              />
              <div className="absolute top-0 h-6 w-0.5 bg-foreground" style={{ left: x(r.median) }} />
            </div>
          </div>
        ))}
        <div className="grid grid-cols-[minmax(0,8rem)_1fr] gap-3 sm:grid-cols-[10rem_1fr]">
          <div />
          <div className="relative h-4 text-[10px] text-muted-foreground">
            {ticks.map((t) => (
              <span key={t} className="absolute -translate-x-1/2" style={{ left: x(t) }}>
                {t}
              </span>
            ))}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
