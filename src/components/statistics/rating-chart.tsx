"use client";

import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export interface RatingSummary {
  rating: number;
  peak: number;
  games: number;
  provisional: boolean;
  history: { playedAt: string; rating: number }[];
}

const START = 1500;

export function RatingChart({ rating }: { rating: RatingSummary }) {
  const data = [{ game: 0, rating: START, date: "Start" }].concat(
    rating.history.map((h, i) => ({
      game: i + 1,
      rating: h.rating,
      date: new Date(h.playedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }),
    })),
  );
  const values = data.map((d) => d.rating);
  const lo = Math.floor((Math.min(...values) - 20) / 50) * 50;
  const hi = Math.ceil((Math.max(...values) + 20) / 50) * 50;

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between space-y-0">
        <div>
          <CardTitle>Rating</CardTitle>
          <CardDescription>Elo: beating stronger players gains more</CardDescription>
        </div>
        <div className="text-right">
          <p className="text-2xl font-bold tabular-nums">{rating.rating}</p>
          <p className="text-xs text-muted-foreground">
            {rating.provisional ? "provisional" : `peak ${rating.peak}`}
          </p>
        </div>
      </CardHeader>
      <CardContent>
        <ResponsiveContainer width="100%" height={260}>
          <LineChart data={data} margin={{ top: 5, right: 10, left: -10, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" className="stroke-muted" vertical={false} />
            <XAxis dataKey="game" className="text-xs" tickFormatter={(v) => (v === 0 ? "" : `#${v}`)} minTickGap={30} />
            <YAxis domain={[lo, hi]} className="text-xs" width={48} />
            <ReferenceLine y={START} stroke="var(--muted-foreground)" strokeDasharray="4 4" strokeOpacity={0.6} />
            <Tooltip
              contentStyle={{ backgroundColor: "var(--card)", border: "1px solid var(--border)", borderRadius: "var(--radius)" }}
              labelFormatter={(_, payload) => (payload?.[0]?.payload?.date as string) ?? ""}
              formatter={(value: number) => [value, "Rating"]}
            />
            <Line type="monotone" dataKey="rating" stroke="var(--chart-1)" strokeWidth={2} dot={false} activeDot={{ r: 5 }} />
          </LineChart>
        </ResponsiveContainer>
      </CardContent>
    </Card>
  );
}
