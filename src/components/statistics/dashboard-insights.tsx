"use client";

import { useEffect, useState } from "react";
import { CalendarHeatmap } from "@/components/statistics/calendar-heatmap";
import { ScoreSpread, type SpreadRow } from "@/components/statistics/score-spread";

interface Insights {
  year: number;
  years: number[];
  calendar: Record<string, number>;
  spread: SpreadRow[];
}

/** Calendar of game nights plus each regular's score spread. Loads on its own so the dashboard isn't held up. */
export function DashboardInsights() {
  const [year, setYear] = useState<number | null>(null);
  const [data, setData] = useState<Insights | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/insights${year ? `?year=${year}` : ""}`)
      .then((r) => (r.ok ? (r.json() as Promise<Insights>) : null))
      .then((d) => !cancelled && setData(d))
      .catch(() => !cancelled && setData(null));
    return () => {
      cancelled = true;
    };
  }, [year]);

  if (!data) return null;

  return (
    <div className="space-y-4">
      {data.years.length > 1 && (
        <div className="flex justify-end">
          <select
            value={data.year}
            onChange={(e) => setYear(Number(e.target.value))}
            className="h-9 rounded-md border bg-background px-2 text-sm"
            aria-label="Year"
          >
            {data.years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </div>
      )}
      <CalendarHeatmap year={data.year} calendar={data.calendar} />
      <ScoreSpread rows={data.spread} />
    </div>
  );
}
