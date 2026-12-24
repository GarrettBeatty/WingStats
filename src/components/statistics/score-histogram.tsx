"use client";

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

interface Spread {
  p25: number;
  median: number;
  p75: number;
  stdDev: number;
}

export function ScoreHistogram({
  bins,
  spread,
}: {
  bins: { from: number; to: number; games: number }[];
  spread: Spread;
}) {
  const data = bins.map((b) => ({ ...b, label: `${b.from}s` }));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Score Distribution</CardTitle>
        <CardDescription>
          Half your games land between <span className="font-medium text-foreground">{spread.p25}</span> and{" "}
          <span className="font-medium text-foreground">{spread.p75}</span> (median {spread.median}, ±{spread.stdDev})
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ResponsiveContainer width="100%" height={260}>
          <BarChart data={data} margin={{ top: 5, right: 10, left: -20, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" className="stroke-muted" vertical={false} />
            <XAxis dataKey="label" className="text-xs" interval={0} />
            <YAxis allowDecimals={false} className="text-xs" />
            <Tooltip
              cursor={{ fill: "var(--muted)" }}
              contentStyle={{ backgroundColor: "var(--card)", border: "1px solid var(--border)", borderRadius: "var(--radius)" }}
              labelFormatter={(_, payload) => {
                const p = payload?.[0]?.payload as { from: number; to: number } | undefined;
                return p ? `${p.from}–${p.to} points` : "";
              }}
              formatter={(value: number) => [value, value === 1 ? "game" : "games"]}
            />
            <Bar dataKey="games" fill="var(--chart-2)" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </CardContent>
    </Card>
  );
}
