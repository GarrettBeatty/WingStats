/**
 * Bettor standings, stats and achievements, all derived from betting history.
 */
import { BAILOUT_BALANCE, START_BALANCE, clamp, db, potsWhere, type BetRow, type ChallengeRow, type Leg } from "@/lib/betting";

export interface Achievement {
  id: string;
  emoji: string;
  name: string;
  description: string;
}

export const ACHIEVEMENTS: Achievement[] = [
  { id: "longshot", emoji: "🎯", name: "Longshot", description: "Cashed a bet at +1000 or longer" },
  { id: "on-fire", emoji: "🔥", name: "On fire", description: "Won 5 bets in a row" },
  { id: "four-leg", emoji: "🧩", name: "Four-leg parlay", description: "Cashed a 4-leg parlay" },
  { id: "high-roller", emoji: "💎", name: "High roller", description: "Bet 500+ seeds at once" },
  { id: "frequent-flyer", emoji: "🚑", name: "Frequent flyer", description: `Took 3 bailouts back to ${BAILOUT_BALANCE}` },
  { id: "duelist", emoji: "⚔️", name: "Duelist", description: "Won 3 pots" },
  { id: "oracle", emoji: "🔮", name: "Oracle", description: "Cashed a futures bet" },
  { id: "champion", emoji: "👑", name: "Season champion", description: "Finished a month with the most seeds" },
];

export interface BettorStanding {
  username: string;
  balance: number;
  /** Seeds up or down from the season's 1,000 start. */
  net: number;
  bets: number;
  won: number;
  lost: number;
  open: number;
  winRate: number | null;
  /** All-time profit on settled bets, futures, pots and challenges. */
  profit: number;
  biggestWin: number;
  longestStreak: number;
  currentStreak: number;
  style: string | null;
  achievements: string[];
  titles: number;
}

interface FutureRow {
  username: string;
  stake: number;
  payout: number;
  status: string;
  probability: number;
  created_at: string;
}

/** Every bettor's stats, best bankroll first. */
export async function standings(): Promise<BettorStanding[]> {
  const [bettors, bets, futures, challenges, seasons, pots] = await Promise.all([
    db().prepare("SELECT username, balance, bailouts FROM bettors").all<{ username: string; balance: number; bailouts: number }>(),
    db().prepare("SELECT * FROM bets ORDER BY id").all<BetRow>(),
    db().prepare("SELECT username, stake, payout, status, probability, created_at FROM future_bets ORDER BY id").all<FutureRow>(),
    db().prepare("SELECT * FROM challenges WHERE status = 'settled'").all<ChallengeRow>(),
    db().prepare("SELECT champion FROM seasons WHERE champion IS NOT NULL").all<{ champion: string }>(),
    potsWhere(),
  ]);

  return bettors.results
    .map((b) => {
      const me = b.username.toLowerCase();
      const mine = bets.results.filter((x) => x.username.toLowerCase() === me);
      const myFutures = futures.results.filter((x) => x.username.toLowerCase() === me);
      const myChallenges = challenges.results.filter((c) => c.challenger === me || c.opponent === me);
      const myPots = pots
        .filter((p) => p.status === "settled")
        .flatMap((p) => p.players.filter((x) => x.username.toLowerCase() === me).map((x) => x.payout - p.stake));

      // Settled results in order, for win rate and streaks.
      const settled = [
        ...mine.filter((x) => x.status === "won" || x.status === "lost").map((x) => ({ at: x.settled_at ?? x.created_at, won: x.status === "won" })),
        ...myFutures.filter((x) => x.status !== "open").map((x) => ({ at: x.created_at, won: x.status === "won" })),
      ].sort((a, b) => a.at.localeCompare(b.at));
      let longest = 0;
      let run = 0;
      for (const s of settled) {
        run = s.won ? run + 1 : 0;
        longest = Math.max(longest, run);
      }
      const won = settled.filter((s) => s.won).length;

      const profit =
        mine.reduce((p, x) => p + (x.status === "won" ? x.payout - x.stake : x.status === "lost" ? -x.stake : 0), 0) +
        myFutures.reduce((p, x) => p + (x.status === "won" ? x.payout - x.stake : x.status === "lost" ? -x.stake : 0), 0) +
        myChallenges.reduce((p, c) => p + (c.winner === me ? c.stake : -c.stake), 0) +
        myPots.reduce((p, net) => p + net, 0);

      const legs = mine.flatMap((x) => JSON.parse(x.legs) as Leg[]);
      const avgLeg = legs.length ? legs.reduce((s, l) => s + l.probability, 0) / legs.length : 0;
      const style =
        mine.length < 3 ? null : avgLeg >= 0.6 ? "Chalk eater" : mine.some((x) => (JSON.parse(x.legs) as Leg[]).length > 1) && avgLeg < 0.45 ? "Parlay degenerate" : avgLeg <= 0.35 ? "Longshot hunter" : "Balanced";

      const priceOf = (x: BetRow) => (JSON.parse(x.legs) as Leg[]).reduce((p, l) => p * clamp(l.probability), 1);
      const titles = seasons.results.filter((s) => s.champion.toLowerCase() === me).length;
      const achievements: string[] = [];
      if (mine.some((x) => x.status === "won" && priceOf(x) <= 1 / 11)) achievements.push("longshot");
      if (longest >= 5) achievements.push("on-fire");
      if (mine.some((x) => x.status === "won" && (JSON.parse(x.legs) as Leg[]).length >= 4)) achievements.push("four-leg");
      if ([...mine, ...myFutures].some((x) => x.stake >= 500)) achievements.push("high-roller");
      if (b.bailouts >= 3) achievements.push("frequent-flyer");
      if (myChallenges.filter((c) => c.winner === me).length + myPots.filter((net) => net > 0).length >= 3) achievements.push("duelist");
      if (myFutures.some((x) => x.status === "won")) achievements.push("oracle");
      if (titles) achievements.push("champion");

      return {
        username: b.username,
        balance: b.balance,
        net: b.balance - START_BALANCE,
        bets: mine.length + myFutures.length,
        won,
        lost: settled.length - won,
        open: mine.filter((x) => x.status === "open").length + myFutures.filter((x) => x.status === "open").length,
        winRate: settled.length ? won / settled.length : null,
        profit,
        biggestWin: Math.max(0, ...mine.filter((x) => x.status === "won").map((x) => x.payout - x.stake), ...myFutures.filter((x) => x.status === "won").map((x) => x.payout - x.stake)),
        longestStreak: longest,
        currentStreak: run,
        style,
        achievements,
        titles,
      };
    })
    .sort((a, b) => b.balance - a.balance || b.profit - a.profit);
}

export async function standingFor(username: string): Promise<BettorStanding | null> {
  return (await standings()).find((s) => s.username.toLowerCase() === username.toLowerCase()) ?? null;
}
