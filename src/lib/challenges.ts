/**
 * Bettor-vs-bettor challenges from before /play. Nothing creates them any
 * more, but open ones can still be answered, settled and refunded. Three kinds:
 *
 * - table:  one side of a line on a betting table (see betting.ts)
 * - duel:   "I outscore you in our next game together". The next uploaded game
 *           with both players settles it, and a tie refunds
 * - future: one side of a month-long futures line, settled at season end
 *
 * The challenger backs their side and the opponent takes the other. Both put
 * up the same stake and the winner takes both.
 */
import type { Game } from "@/types/wingspan";
import { loadPlayerDirectory, type PlayerDirectory } from "@/lib/players";
import { participants } from "@/lib/analytics";
import {
  challengeView,
  credit,
  db,
  now,
  respondToChallenge as respond,
  type ChallengeRow,
  type ChallengeView,
} from "@/lib/betting";
import { currentSeason, housekeeping } from "@/lib/seasons";

export async function respondToChallenge(id: number, username: string, accept: boolean) {
  await housekeeping();
  return respond(id, username, accept, currentSeason().season);
}

// ------------------------------------------------------------------ settling

export interface SettledDuel {
  id: number;
  challenger: string;
  opponent: string;
  stake: number;
  /** null when they tied and both got their stake back. */
  winner: string | null;
  scores: Record<string, number>;
  channelId: string | null;
}

/** Settle accepted duels between two players who were both in this game. */
export async function settleDuels(game: Game, dir?: PlayerDirectory): Promise<SettledDuel[]> {
  const directory = dir ?? (await loadPlayerDirectory());
  const scored = { ...game, players: game.players.filter((p) => p.totalScore > 0) };
  const score = new Map(participants(scored, directory).map((p) => [p.id, p.score]));
  if (score.size < 2) return [];

  const { results } = await db()
    .prepare("SELECT * FROM challenges WHERE kind = 'duel' AND status = 'accepted' AND accepted_at <= ?")
    .bind(game.createdAt)
    .all<ChallengeRow>();
  const settled: SettledDuel[] = [];
  const at = now();
  for (const c of results) {
    const [, me, them] = c.selection_id.split(":");
    if (!score.has(me) || !score.has(them)) continue;
    const a = score.get(me)!;
    const b = score.get(them)!;
    const winner = a > b ? c.challenger : b > a ? c.opponent : null;
    const res = await db()
      .prepare(
        "UPDATE challenges SET status = ?, winner = ?, settled_at = ?, game_id = ?, announced = 0 WHERE id = ? AND status = 'accepted'",
      )
      .bind(winner ? "settled" : "void", winner, at, game.id, c.id)
      .run();
    if (!res.meta.changes) continue;
    await db().batch(winner ? [credit(winner, c.stake * 2)] : [credit(c.challenger, c.stake), credit(c.opponent, c.stake)]);
    settled.push({ id: c.id, challenger: c.challenger, opponent: c.opponent, stake: c.stake, winner, scores: { [c.challenger]: a, [c.opponent]: b }, channelId: c.channel_id });
  }
  return settled;
}

// -------------------------------------------------------------- announcing

export interface ChallengeResult extends ChallengeView {
  channelId: string | null;
}

/**
 * Settled duels and futures challenges nobody has posted yet. The bot posts
 * duels from its own uploads right away, so give it a minute first.
 */
export async function unannouncedChallenges(): Promise<ChallengeResult[]> {
  await housekeeping();
  const cutoff = new Date(Date.now() - 60_000).toISOString();
  const { results } = await db()
    .prepare("SELECT * FROM challenges WHERE announced = 0 AND settled_at < ? ORDER BY id")
    .bind(cutoff)
    .all<ChallengeRow>();
  const fallback = await db()
    .prepare("SELECT channel_id FROM challenges WHERE channel_id IS NOT NULL ORDER BY id DESC LIMIT 1")
    .first<{ channel_id: string }>();
  return results.map((r) => ({ ...challengeView(r), channelId: r.channel_id ?? fallback?.channel_id ?? null }));
}

export async function markChallengesAnnounced(ids: number[]) {
  if (!ids.length) return;
  await db().batch(ids.map((id) => db().prepare("UPDATE challenges SET announced = 1 WHERE id = ?").bind(id)));
}
