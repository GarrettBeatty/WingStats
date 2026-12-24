import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormPills } from "@/components/statistics/form-pills";
import type { ScoreBreakdown } from "@/types/wingspan";

interface GameRecord {
  points: number;
  gameId: string;
  playedAt: string;
}

export interface PlayerRecordsData {
  form: ("W" | "L")[];
  currentStreak: { kind: "W" | "L"; length: number } | null;
  longestWinStreak: number;
  longestLossStreak: number;
  bestGame: GameRecord | null;
  bestByCategory: Partial<Record<keyof ScoreBreakdown, GameRecord>>;
  biggestWin: GameRecord | null;
  histogram: { from: number; to: number; games: number }[];
  spread: { min: number; p25: number; median: number; p75: number; max: number; mean: number; stdDev: number };
}

const LABELS: Record<keyof ScoreBreakdown, string> = {
  birds: "Birds", bonus: "Bonus cards", endOfRound: "Round goals", eggs: "Eggs",
  cachedFood: "Cached food", tuckedCards: "Tucked cards", nectar: "Nectar", duetTokens: "Duet tokens",
};

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

function Trophy({ label, value, record, suffix = "pts" }: { label: string; value?: number; record?: GameRecord | null; suffix?: string }) {
  const body = (
    <>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-xl font-bold tabular-nums">
        {record ? record.points : value ?? "–"}
        {(record || value !== undefined) && <span className="ml-1 text-xs font-normal text-muted-foreground">{suffix}</span>}
      </p>
      {record && <p className="text-xs text-muted-foreground">{day(record.playedAt)}</p>}
    </>
  );
  return record ? (
    <Link href={`/games/${record.gameId}`} className="rounded-lg border p-3 transition-colors hover:bg-muted">
      {body}
    </Link>
  ) : (
    <div className="rounded-lg border p-3">{body}</div>
  );
}

export function TrophyCase({ records }: { records: PlayerRecordsData }) {
  const streak = records.currentStreak;
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between space-y-0">
        <div>
          <CardTitle>Trophy Case</CardTitle>
          <CardDescription>Personal records; tap one to open the game</CardDescription>
        </div>
        <div className="text-right">
          <FormPills form={records.form} />
          {streak && streak.length >= 2 && (
            <p className="mt-1 text-xs text-muted-foreground">
              {streak.length} {streak.kind === "W" ? "wins" : "losses"} in a row
            </p>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Trophy label="Best game" record={records.bestGame} />
          <Trophy label="Biggest win" record={records.biggestWin} suffix="pt margin" />
          <Trophy label="Longest win streak" value={records.longestWinStreak} suffix={records.longestWinStreak === 1 ? "game" : "games"} />
          <Trophy label="Longest losing streak" value={records.longestLossStreak} suffix={records.longestLossStreak === 1 ? "game" : "games"} />
        </div>
        <div>
          <p className="mb-2 text-sm font-medium">Best in each category</p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {(Object.keys(LABELS) as (keyof ScoreBreakdown)[])
              .filter((c) => records.bestByCategory[c])
              .map((c) => (
                <Trophy key={c} label={LABELS[c]} record={records.bestByCategory[c]} />
              ))}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
