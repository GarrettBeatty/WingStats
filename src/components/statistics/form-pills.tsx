import { cn } from "@/lib/utils";

/** Recent results as W/L chips, newest first. */
export function FormPills({ form, className }: { form: ("W" | "L")[]; className?: string }) {
  if (form.length === 0) return <span className="text-muted-foreground">–</span>;
  return (
    <span className={cn("inline-flex gap-0.5", className)} aria-label={`Recent results, newest first: ${form.join(" ")}`}>
      {form.map((r, i) => (
        <span
          key={i}
          className={cn(
            "inline-flex h-5 w-5 items-center justify-center rounded text-[10px] font-bold text-white",
            r === "W" ? "bg-emerald-600" : "bg-rose-500/80",
          )}
        >
          {r}
        </span>
      ))}
    </span>
  );
}

export function StreakBadge({ streak }: { streak: { kind: "W" | "L"; length: number } | null }) {
  if (!streak || streak.length < 3) return null;
  return streak.kind === "W" ? (
    <span className="text-xs font-medium text-orange-600" title={`${streak.length} wins in a row`}>🔥 {streak.length}</span>
  ) : (
    <span className="text-xs font-medium text-sky-600" title={`${streak.length} losses in a row`}>🧊 {streak.length}</span>
  );
}
