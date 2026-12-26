"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

const MAX_PLAYERS = 5;
const GROUPS = ["Winner", "Player points", "Spreads", "Head-to-head", "Table", "Props"] as const;
type Format = "american" | "decimal" | "percent";

interface RosterPlayer {
  name: string;
  rating: number;
  games: number;
  provisional: boolean;
}

interface Selection {
  id: string;
  label: string;
  probability: number;
  result?: "won" | "lost";
  /** On a betting table: the price before bets moved the line. */
  fairProbability?: number;
}

interface Market {
  id: string;
  group: (typeof GROUPS)[number];
  title: string;
  subtitle?: string;
  selections: Selection[];
}

interface Board {
  players: { name: string; rating: number; provisional: boolean; games: number; projected: number; spread: number }[];
  markets: Market[];
  sameTableGames: number;
  lastSameTableGameId: string | null;
  graded?: { gameId: string; playedAt: string; scores: { name: string; score: number; isWinner: boolean }[] };
}

interface TableBet {
  id: number;
  username: string;
  legs: { selectionId: string; label: string; marketTitle: string; probability: number; result?: "won" | "lost" }[];
  stake: number;
  payout: number;
  status: "open" | "won" | "lost" | "void";
}

interface TableChallenge {
  id: number;
  challenger: string;
  opponent: string;
  label: string;
  marketTitle: string;
  stake: number;
  status: "pending" | "accepted" | "declined" | "settled" | "void";
  winner: string | null;
}

interface TablePot {
  lobbyId: number;
  stake: number;
  total: number;
  status: "started" | "settled" | "void";
  players: { username: string; payout: number }[];
}

interface TableInfo {
  id: number;
  createdBy: string;
  createdAt: string;
  locksAt: string;
  locked: boolean;
  status: "open" | "settled" | "void";
  gameId: string | null;
  bets: TableBet[];
  challenges: TableChallenge[];
  pots: TablePot[];
}

interface Leg {
  marketId: string;
  marketTitle: string;
  selection: Selection;
}

const clamp = (p: number) => Math.min(Math.max(p, 0.01), 0.99);

function formatOdds(p: number, format: Format) {
  if (format === "percent") return `${(p * 100).toFixed(p < 0.1 ? 1 : 0)}%`;
  if (format === "decimal") return (1 / clamp(p)).toFixed(2);
  const q = clamp(p);
  return q >= 0.5 ? `-${Math.round((100 * q) / (1 - q))}` : `+${Math.round((100 * (1 - q)) / q)}`;
}

/** American odds for long shots can run past what a 1% floor allows; show combined parlay odds unclamped. */
function formatParlay(p: number, format: Format) {
  if (format === "percent") return `${(p * 100).toFixed(p < 0.01 ? 2 : 1)}%`;
  if (format === "decimal") return (1 / p).toFixed(2);
  return p >= 0.5 ? `-${Math.round((100 * p) / (1 - p))}` : `+${Math.round((100 * (1 - p)) / p).toLocaleString()}`;
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

function Sportsbook() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const gameId = searchParams.get("game");
  const tableId = searchParams.get("table");
  const selected = (searchParams.get("players") ?? "").split(",").filter(Boolean);
  const query = tableId
    ? `table=${encodeURIComponent(tableId)}`
    : gameId
      ? `game=${encodeURIComponent(gameId)}`
      : `players=${encodeURIComponent(selected.join(","))}`;
  const ready = !!tableId || !!gameId || selected.length >= 2;

  const [roster, setRoster] = useState<RosterPlayer[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [format, setFormat] = useState<Format>("american");
  const [result, setResult] = useState<{ query: string; board: Board | null; table?: TableInfo; error: string | null } | null>(null);
  const [slip, setSlip] = useState<{ query: string; legs: Leg[] }>({ query: "", legs: [] });

  useEffect(() => {
    fetch("/api/ratings")
      .then((r) => r.json() as Promise<{ players: RosterPlayer[] }>)
      .then((d) => setRoster(d.players))
      .catch(() => setRoster([]));
  }, []);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    fetch(tableId ? `/api/tables/${encodeURIComponent(tableId)}` : `/api/board?${query}`)
      .then(async (r) => {
        const body = (await r.json()) as Board & { table?: TableInfo & { board: Board }; error?: string };
        if (!r.ok) throw new Error(body.error ?? "Failed to load the board");
        return body;
      })
      .then((b) => {
        if (cancelled) return;
        if (b.table) {
          const { board: tableBoard, ...info } = b.table;
          setResult({ query, board: tableBoard, table: info, error: null });
        } else {
          setResult({ query, board: b, error: null });
        }
      })
      .catch((e: Error) => !cancelled && setResult({ query, board: null, error: e.message }));
    return () => {
      cancelled = true;
    };
  }, [query, ready, tableId]);

  const current = ready && result?.query === query ? result : null;
  const board = current?.board ?? null;
  const table = current?.table ?? null;
  // A new table starts a fresh slip.
  const legs = slip.query === query ? slip.legs : [];

  const toggleLeg = (market: Market, selection: Selection) =>
    setSlip((prev) => {
      const prevLegs = prev.query === query ? prev.legs : [];
      const rest = prevLegs.filter((l) => l.marketId !== market.id); // one pick per market
      const already = prevLegs.some((l) => l.selection.id === selection.id);
      return { query, legs: already ? rest : [...rest, { marketId: market.id, marketTitle: market.title, selection }] };
    });

  const seat = (name: string) => {
    const on = selected.includes(name);
    if (!on && selected.length >= MAX_PLAYERS) return;
    const next = on ? selected.filter((n) => n !== name) : [...selected, name];
    router.replace(next.length ? `${pathname}?players=${next.map(encodeURIComponent).join(",")}` : pathname, { scroll: false });
  };

  const regulars = roster.filter((p) => !p.provisional);
  const visible = showAll ? roster : regulars.concat(roster.filter((p) => p.provisional && selected.includes(p.name)));
  const hidden = roster.length - visible.length;

  return (
    <div className="space-y-6 pb-24 lg:pb-0">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Sportsbook</h1>
          <p className="text-muted-foreground">
            Fair odds for tonight&apos;s table, no house edge. Bragging rights only.
          </p>
        </div>
        <div className="inline-flex rounded-md border p-0.5 text-sm" role="group" aria-label="Odds format">
          {(
            [
              ["american", "+150"],
              ["decimal", "2.50"],
              ["percent", "40%"],
            ] as const
          ).map(([f, sample]) => (
            <button
              key={f}
              type="button"
              onClick={() => setFormat(f)}
              aria-pressed={format === f}
              title={f === "american" ? "American odds" : f === "decimal" ? "Decimal odds" : "Probability"}
              className={cn("rounded px-2.5 py-1 tabular-nums", format === f ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
            >
              {sample}
            </button>
          ))}
        </div>
      </div>

      {tableId ? (
        board && table && <TableHeader table={table} board={board} />
      ) : gameId ? (
        board?.graded && (
          <Card className="border-emerald-300 dark:border-emerald-800">
            <CardHeader>
              <CardTitle>Graded: the {day(board.graded.playedAt)} game</CardTitle>
              <CardDescription>
                The board as it stood before this game, with every line settled against the real scores.{" "}
                <Link href={`/odds?players=${board.players.map((p) => encodeURIComponent(p.name)).join(",")}`} className="underline">
                  Tonight&apos;s board for this table →
                </Link>
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {[...board.graded.scores]
                .sort((a, b) => b.score - a.score)
                .map((s) => (
                  <Link key={s.name} href={`/games/${board.graded!.gameId}`} className="rounded-full border px-3 py-1 text-sm hover:bg-muted">
                    {s.isWinner && "🏆 "}
                    <span className="font-medium">{s.name}</span> {s.score}
                  </Link>
                ))}
            </CardContent>
          </Card>
        )
      ) : (
        <Card>
          <CardContent className="space-y-3 pt-6">
            <div className="flex flex-wrap gap-2">
              {visible.map((p) => {
                const on = selected.includes(p.name);
                const full = !on && selected.length >= MAX_PLAYERS;
                return (
                  <button
                    key={p.name}
                    type="button"
                    onClick={() => seat(p.name)}
                    disabled={full}
                    aria-pressed={on}
                    className={cn(
                      "rounded-full border px-3 py-1.5 text-sm transition-colors",
                      on ? "border-primary bg-primary font-medium text-primary-foreground" : "hover:bg-muted",
                      full && "cursor-not-allowed opacity-40",
                    )}
                  >
                    {p.name}
                    <span className={cn("ml-1.5 text-xs", on ? "opacity-70" : "text-muted-foreground")}>{p.rating}</span>
                  </button>
                );
              })}
              {hidden > 0 && (
                <button type="button" onClick={() => setShowAll(true)} className="px-2 text-sm text-muted-foreground hover:underline">
                  + {hidden} occasional {hidden === 1 ? "player" : "players"}
                </button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {selected.length < 2
                ? "Who's playing tonight? Tap 2–5 players to open the board."
                : selected.length >= MAX_PLAYERS
                  ? "Table's full: Wingspan seats 5."
                  : `${selected.length} seated.`}
              {board && board.sameTableGames > 0 && board.lastSameTableGameId && (
                <>
                  {" "}
                  This table has played {board.sameTableGames} {board.sameTableGames === 1 ? "time" : "times"}.{" "}
                  <Link href={`/odds?game=${board.lastSameTableGameId}`} className="underline">
                    See how the board did last time →
                  </Link>
                </>
              )}
            </p>
          </CardContent>
        </Card>
      )}

      {current?.error && <p className="text-red-500">{current.error}</p>}
      {ready && !current && <p className="text-muted-foreground">Setting the lines...</p>}

      {board && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="space-y-8">
            <ProjectionStrip board={board} />
            {table && <TableBets table={table} format={format} />}
            {GROUPS.map((group) => {
              const markets = board.markets.filter((m) => m.group === group);
              if (markets.length === 0) return null;
              return (
                <section key={group} className="space-y-3">
                  <h2 className="text-lg font-semibold">{group}</h2>
                  <div className={cn("grid gap-3", group === "Winner" ? "" : "xl:grid-cols-2")}>
                    {markets.map((m) => (
                      <MarketCard
                        key={m.id}
                        market={m}
                        format={format}
                        picked={legs.find((l) => l.marketId === m.id)?.selection.id}
                        onPick={(s) => toggleLeg(m, s)}
                      />
                    ))}
                  </div>
                </section>
              );
            })}
            <p className="text-xs text-muted-foreground">
              How the lines are set: the winner market uses Elo ratings, like the rest of the site. Points markets simulate the
              table 20,000 times from each player&apos;s last 30 games, adjusted for table size (bigger tables score lower).
              Lines sit near 50/50, and odds carry no house edge.
            </p>
          </div>
          <BetSlip legs={legs} format={format} graded={!!board.graded} onRemove={(id) => setSlip({ query, legs: legs.filter((l) => l.selection.id !== id) })} onClear={() => setSlip({ query, legs: [] })} />
        </div>
      )}
    </div>
  );
}

function TableHeader({ table, board }: { table: TableInfo; board: Board }) {
  const names = board.players.map((p) => p.name).join(" vs ");
  const status =
    table.status === "settled"
      ? "Settled"
      : table.status === "void"
        ? "Void: no game was uploaded, so every stake was refunded"
        : table.locked
          ? "Locked: waiting for the scoresheet"
          : `Taking bets until ${new Date(table.locksAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  return (
    <Card className={table.status === "open" && !table.locked ? "border-emerald-300 dark:border-emerald-800" : undefined}>
      <CardHeader>
        <CardTitle>
          Table #{table.id}: {names}
        </CardTitle>
        <CardDescription>
          {status}. Opened by {table.createdBy}. Bet with <code>/bet</code> in Discord. The odds were set when the table opened and move
          as bets come in (▲ more expensive, ▼ cheaper). Players can only bet on themselves.
        </CardDescription>
      </CardHeader>
      {board.graded && (
        <CardContent className="flex flex-wrap gap-2">
          {[...board.graded.scores]
            .sort((a, b) => b.score - a.score)
            .map((s) => (
              <Link key={s.name} href={`/games/${board.graded!.gameId}`} className="rounded-full border px-3 py-1 text-sm hover:bg-muted">
                {s.isWinner && "🏆 "}
                <span className="font-medium">{s.name}</span> {s.score}
              </Link>
            ))}
        </CardContent>
      )}
    </Card>
  );
}

function TableBets({ table, format }: { table: TableInfo; format: Format }) {
  return (
    <section className="space-y-3">
      {table.pots.map((pot) => (
        <p key={pot.lobbyId} className="rounded-lg border p-3 text-sm">
          ⚔️ <span className="font-medium">{pot.total}-seed pot</span> · {pot.players.map((p) => p.username).join(", ")} put in{" "}
          {pot.stake} each.{" "}
          <span className="text-muted-foreground">
            {pot.status === "settled"
              ? pot.players
                  .filter((p) => p.payout > 0)
                  .map((p) => `${p.username} won ${p.payout}`)
                  .join(", ")
              : pot.status === "void"
                ? "Refunded"
                : "Top scorer takes it"}
          </span>
        </p>
      ))}
      <h2 className="text-lg font-semibold">Bets on this table</h2>
      {table.bets.length === 0 ? (
        <p className="text-sm text-muted-foreground">No bets yet.</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {table.bets.map((b) => {
            const combined = b.legs.reduce((p, l) => p * clamp(l.probability), 1);
            return (
              <div
                key={b.id}
                className={cn(
                  "rounded-lg border p-3 text-sm",
                  b.status === "won" && "border-emerald-500 bg-emerald-50 dark:bg-emerald-950",
                  b.status === "lost" && "opacity-60",
                )}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate font-medium">{b.username}</span>
                  <span className="shrink-0 font-mono tabular-nums">{formatParlay(combined, format)}</span>
                </div>
                <ul className="mt-1 space-y-0.5">
                  {b.legs.map((l) => (
                    <li key={l.selectionId} className="truncate text-muted-foreground">
                      {l.result === "won" ? "✓ " : l.result === "lost" ? "✗ " : "• "}
                      <span className="text-foreground">{l.label}</span> · {l.marketTitle}
                    </li>
                  ))}
                </ul>
                <p className="mt-1 text-xs">
                  {b.status === "won"
                    ? `Won ${b.payout - b.stake} seeds`
                    : b.status === "lost"
                      ? `Lost ${b.stake} seeds`
                      : b.status === "void"
                        ? `${b.stake} seeds refunded`
                        : `${b.stake} seeds to win ${b.payout}`}
                </p>
              </div>
            );
          })}
        </div>
      )}
      {table.challenges.some((c) => c.status !== "declined") && (
        <>
          <h3 className="pt-2 font-semibold">Challenges</h3>
          <ul className="space-y-1 text-sm">
            {table.challenges
              .filter((c) => c.status !== "declined")
              .map((c) => (
                <li key={c.id}>
                  ⚔️ <span className="font-medium">{c.challenger}</span> backs {c.marketTitle}: {c.label}, vs{" "}
                  <span className="font-medium">{c.opponent}</span> for {c.stake} each:{" "}
                  <span className="text-muted-foreground">
                    {c.status === "settled"
                      ? `${c.winner} won ${c.stake * 2}`
                      : c.status === "pending"
                        ? "waiting for an answer"
                        : c.status === "void"
                          ? "refunded"
                          : "on"}
                  </span>
                </li>
              ))}
          </ul>
        </>
      )}
    </section>
  );
}

function ProjectionStrip({ board }: { board: Board }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {board.players.map((p) => (
        <div key={p.name} className="rounded-lg border p-3">
          <Link href={`/players/${encodeURIComponent(p.name)}`} className="block truncate font-medium hover:underline">
            {p.name}
          </Link>
          <p className="text-xs text-muted-foreground">
            {p.games === 0 ? "no games yet" : `${p.rating}${p.provisional ? "?" : ""} rating`} · projects{" "}
            <span className="font-medium text-foreground">{Math.round(p.projected)}</span> ± {Math.round(p.spread)}
          </p>
        </div>
      ))}
    </div>
  );
}

function MarketCard({
  market,
  format,
  picked,
  onPick,
}: {
  market: Market;
  format: Format;
  picked?: string;
  onPick: (s: Selection) => void;
}) {
  const many = market.selections.length > 2;
  return (
    <Card className="gap-0 py-0">
      <div className="px-4 pt-3">
        <p className="truncate text-sm font-medium">{market.title}</p>
        {market.subtitle && <p className="truncate text-xs text-muted-foreground">{market.subtitle}</p>}
      </div>
      <div className={cn("grid gap-2 p-3", many ? "grid-cols-1 sm:grid-cols-2 2xl:grid-cols-3" : "grid-cols-2")}>
        {market.selections.map((s) => {
          const on = picked === s.id;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => onPick(s)}
              aria-pressed={on}
              className={cn(
                "flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-sm transition-colors",
                on ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted",
                s.result === "won" && !on && "border-emerald-500 bg-emerald-50 dark:bg-emerald-950",
                s.result === "lost" && !on && "opacity-50",
              )}
            >
              <span className="min-w-0 truncate">
                {s.result === "won" && "✓ "}
                {s.label}
              </span>
              <span className="flex shrink-0 items-baseline gap-1">
                {s.fairProbability !== undefined && Math.abs(s.fairProbability - s.probability) >= 0.005 && (
                  <span
                    className={cn("text-xs", s.probability > s.fairProbability ? "text-rose-500" : "text-emerald-600")}
                    title={`Opened at ${formatOdds(s.fairProbability, format)}; moved by the bets placed`}
                  >
                    {s.probability > s.fairProbability ? "▲" : "▼"}
                  </span>
                )}
                <span className="font-mono font-semibold tabular-nums">{formatOdds(s.probability, format)}</span>
              </span>
            </button>
          );
        })}
      </div>
    </Card>
  );
}

function BetSlip({
  legs,
  format,
  graded,
  onRemove,
  onClear,
}: {
  legs: Leg[];
  format: Format;
  graded: boolean;
  onRemove: (selectionId: string) => void;
  onClear: () => void;
}) {
  const [stake, setStake] = useState(10);
  const [open, setOpen] = useState(false);
  const probability = useMemo(() => legs.reduce((p, l) => p * clamp(l.selection.probability), 1), [legs]);
  const payout = legs.length ? stake / probability : 0;
  const hit = graded && legs.length > 0 ? legs.every((l) => l.selection.result === "won") : null;

  const body = (
    <div className="space-y-3">
      {legs.length === 0 ? (
        <p className="text-sm text-muted-foreground">Tap any odds to add a pick. Add more to build a parlay.</p>
      ) : (
        <>
          <ul className="space-y-2">
            {legs.map((l) => (
              <li key={l.selection.id} className="flex items-start justify-between gap-2 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-medium">
                    {l.selection.result === "won" && <span className="text-emerald-600">✓ </span>}
                    {l.selection.result === "lost" && <span className="text-rose-600">✗ </span>}
                    {l.selection.label}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">{l.marketTitle}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="font-mono tabular-nums">{formatOdds(l.selection.probability, format)}</span>
                  <button type="button" onClick={() => onRemove(l.selection.id)} className="text-muted-foreground hover:text-foreground" aria-label={`Remove ${l.selection.label}`}>
                    ✕
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <div className="space-y-2 border-t pt-3 text-sm">
            <div className="flex justify-between">
              <span>{legs.length === 1 ? "Single" : `${legs.length}-leg parlay`}</span>
              <span className="font-mono font-semibold tabular-nums">{formatParlay(probability, format)}</span>
            </div>
            <label className="flex items-center justify-between gap-2">
              <span>Stake (seeds)</span>
              <input
                type="number"
                min={1}
                value={stake}
                onChange={(e) => setStake(Math.max(1, Number(e.target.value) || 1))}
                className="h-8 w-20 rounded-md border bg-background px-2 text-right tabular-nums"
              />
            </label>
            <div className="flex justify-between font-semibold">
              <span>Pays</span>
              <span className="tabular-nums">{Math.round(payout).toLocaleString()} seeds</span>
            </div>
            {hit !== null && (
              <p className={cn("rounded-md px-2 py-1 text-center font-semibold", hit ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" : "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200")}>
                {hit ? `Cashed! +${Math.round(payout - stake).toLocaleString()} seeds` : "Busted"}
              </p>
            )}
            {legs.length > 1 && (
              <p className="text-xs text-muted-foreground">
                Parlay odds multiply the legs as if they were independent. Picks from the same game often aren&apos;t (a high
                table total and a 150+ score tend to come together).
              </p>
            )}
            <button type="button" onClick={onClear} className="text-xs text-muted-foreground underline">
              Clear slip
            </button>
          </div>
        </>
      )}
    </div>
  );

  return (
    <>
      {/* Desktop: sticky sidebar */}
      <aside className="hidden lg:block">
        <Card className="sticky top-20">
          <CardHeader>
            <CardTitle>Bet slip</CardTitle>
          </CardHeader>
          <CardContent>{body}</CardContent>
        </Card>
      </aside>

      {/* Mobile: bar pinned to the bottom that opens the slip */}
      <div className="fixed inset-x-0 bottom-0 z-40 border-t bg-background lg:hidden">
        {open && <div className="max-h-[60vh] overflow-y-auto p-4">{body}</div>}
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex w-full items-center justify-between px-4 py-3 text-sm font-medium"
          aria-expanded={open}
        >
          <span>
            Bet slip{legs.length > 0 && ` · ${legs.length} ${legs.length === 1 ? "pick" : "picks"}`}
          </span>
          <span className="font-mono tabular-nums">
            {legs.length > 0 ? formatParlay(probability, format) : ""} {open ? "▾" : "▴"}
          </span>
        </button>
      </div>
    </>
  );
}

// useSearchParams needs a Suspense boundary when the page is rendered on the server.
export default function SportsbookPage() {
  return (
    <Suspense fallback={<p className="text-muted-foreground">Loading...</p>}>
      <Sportsbook />
    </Suspense>
  );
}
