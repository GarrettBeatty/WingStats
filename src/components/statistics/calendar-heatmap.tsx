"use client";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const DAY_MS = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function level(n: number) {
  if (n === 0) return "bg-muted";
  if (n === 1) return "bg-emerald-300 dark:bg-emerald-900";
  if (n <= 3) return "bg-emerald-500 dark:bg-emerald-700";
  if (n <= 5) return "bg-emerald-600 dark:bg-emerald-500";
  return "bg-emerald-800 dark:bg-emerald-300";
}

/** GitHub-style grid of games per day for one year (UTC dates, weeks start Sunday). */
export function CalendarHeatmap({ year, calendar }: { year: number; calendar: Record<string, number> }) {
  const start = Date.UTC(year, 0, 1);
  const end = Date.UTC(year, 11, 31);
  const firstSunday = start - new Date(start).getUTCDay() * DAY_MS;

  const weeks: { date: string; count: number; inYear: boolean }[][] = [];
  for (let t = firstSunday; t <= end; t += 7 * DAY_MS) {
    weeks.push(
      Array.from({ length: 7 }, (_, d) => {
        const day = t + d * DAY_MS;
        const date = new Date(day).toISOString().slice(0, 10);
        return { date, count: calendar[date] ?? 0, inYear: day >= start && day <= end };
      }),
    );
  }

  const days = Object.values(calendar);
  const total = days.reduce((s, n) => s + n, 0);
  const busiest = Object.entries(calendar).sort((a, b) => b[1] - a[1])[0];
  const monthStarts = weeks.map((w) => {
    const first = w.find((d) => d.inYear && d.date.endsWith("-01"));
    return first ? MONTHS[Number(first.date.slice(5, 7)) - 1] : "";
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Game Nights</CardTitle>
        <CardDescription>
          {total} games on {days.length} days in {year}
          {busiest && (
            <>
              {" "}· busiest: {new Date(busiest[0] + "T00:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })} with {busiest[1]}
            </>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto pb-1">
          <div className="inline-flex flex-col gap-1">
            <div className="flex gap-[3px] pl-7 text-[10px] text-muted-foreground">
              {monthStarts.map((m, i) => (
                <div key={i} className="w-[11px] overflow-visible whitespace-nowrap">{m}</div>
              ))}
            </div>
            <div className="flex gap-[3px]">
              <div className="flex w-6 flex-col gap-[3px] text-[10px] leading-[11px] text-muted-foreground">
                {["", "Mon", "", "Wed", "", "Fri", ""].map((d, i) => (
                  <div key={i} className="h-[11px]">{d}</div>
                ))}
              </div>
              {weeks.map((w, i) => (
                <div key={i} className="flex flex-col gap-[3px]">
                  {w.map((d) => (
                    <div
                      key={d.date}
                      title={d.inYear ? `${d.date}: ${d.count} ${d.count === 1 ? "game" : "games"}` : undefined}
                      className={`h-[11px] w-[11px] rounded-[2px] ${d.inYear ? level(d.count) : "bg-transparent"}`}
                    />
                  ))}
                </div>
              ))}
            </div>
            <div className="flex items-center justify-end gap-1 text-[10px] text-muted-foreground">
              Less
              {[0, 1, 2, 4, 6].map((n) => (
                <div key={n} className={`h-[11px] w-[11px] rounded-[2px] ${level(n)}`} />
              ))}
              More
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
