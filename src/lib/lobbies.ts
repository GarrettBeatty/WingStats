/**
 * /play lobbies. Someone posts a lobby, people join or decline, and anyone
 * who's in can start the game, which opens a betting table for whoever has
 * joined. A lobby nobody starts closes after LOBBY_MINUTES.
 *
 * With a stake, joining puts it in the pot and leaving takes it back out. The
 * pot is settled or refunded along with the table (see betting.ts).
 */
import { identityOf } from "@/lib/analytics";
import { buildBoard, type Board } from "@/lib/board";
import {
  BetError,
  DEFAULT_LOCK_MINUTES,
  MAX_LOCK_MINUTES,
  credit,
  db,
  debit,
  now,
  openTable,
  refundLobby,
  type LobbyRow,
  type TableView,
} from "@/lib/betting";
import { getAllGames } from "@/lib/db";
import { loadPlayerDirectory } from "@/lib/players";
import { housekeeping } from "@/lib/seasons";

export const LOBBY_MINUTES = 15;
const MAX_PLAYERS = 5;

interface LobbyPlayerRow {
  lobby_id: number;
  player_id: string;
  username: string | null;
  name: string;
  state: "invited" | "joined" | "declined";
  payout: number;
}

export interface LobbyView {
  id: number;
  host: string;
  stake: number;
  inviteOnly: boolean;
  status: LobbyRow["status"];
  tableId: number | null;
  expiresAt: string;
  channelId: string | null;
  messageId: string | null;
  players: {
    name: string;
    state: LobbyPlayerRow["state"];
    /** A typed-in name: always in, never in the pot. */
    guest: boolean;
    /** False for a Discord user with no Wingspan name, whose scoresheets can't be matched to them. */
    registered: boolean;
  }[];
}

export interface LobbyInput {
  host: string;
  /** Discord usernames to invite. Empty means anyone can join. */
  invited: string[];
  /** Names of people who aren't on Discord. */
  guests: string[];
  stake: number;
  lockMinutes?: number | null;
  channelId?: string | null;
}

async function lobbyRow(id: number): Promise<LobbyRow> {
  const row = await db().prepare("SELECT * FROM lobbies WHERE id = ?").bind(id).first<LobbyRow>();
  if (!row) throw new BetError(`No lobby #${id}`, 404);
  return row;
}

async function lobbyView(id: number): Promise<LobbyView> {
  const [row, { results: players }, dir] = await Promise.all([
    lobbyRow(id),
    db().prepare("SELECT * FROM lobby_players WHERE lobby_id = ? ORDER BY rowid").bind(id).all<LobbyPlayerRow>(),
    loadPlayerDirectory(),
  ]);
  return {
    id: row.id,
    host: row.host,
    stake: row.stake,
    inviteOnly: !!row.invite_only,
    status: row.status,
    tableId: row.table_id,
    expiresAt: row.expires_at,
    channelId: row.channel_id,
    messageId: row.message_id,
    players: players.map((p) => ({
      name: p.name,
      state: p.state,
      guest: p.username === null,
      registered: p.username === null || dir.resolvePlayerIdentity(p.username).isRegistered,
    })),
  };
}

function assertOpen(lobby: LobbyRow) {
  if (lobby.status === "started" || lobby.status === "settled") throw new BetError("That game has already started");
  if (lobby.status !== "open" || lobby.expires_at <= now()) throw new BetError("That lobby is closed");
}

export async function createLobby(input: LobbyInput): Promise<LobbyView> {
  await housekeeping();
  if (!Number.isInteger(input.stake) || input.stake < 0) throw new BetError("Stake must be a whole number of seeds");
  const dir = await loadPlayerDirectory();
  const host = input.host.toLowerCase();

  // One seat per person, however they were named. Earlier entries win.
  const seats = new Map<string, { username: string | null; name: string; state: LobbyPlayerRow["state"] }>();
  const seat = (name: string, username: string | null, state: LobbyPlayerRow["state"]) => {
    const { id } = identityOf(name, dir);
    if (!seats.has(id)) seats.set(id, { username, name, state });
  };
  seat(host, host, "joined");
  for (const name of input.invited) seat(name.toLowerCase(), name.toLowerCase(), "invited");
  const inviteOnly = seats.size > 1;
  for (const name of input.guests.map((n) => n.trim().replace(/^@/, "")).filter(Boolean)) seat(name, null, "joined");
  if (seats.size > MAX_PLAYERS) throw new BetError(`Wingspan seats at most ${MAX_PLAYERS} players`);

  const lockMinutes = Math.min(Math.max(Math.round(input.lockMinutes ?? DEFAULT_LOCK_MINUTES), 1), MAX_LOCK_MINUTES);
  if (input.stake) await debit(host, input.stake);
  let id: number | null = null;
  try {
    const row = await db()
      .prepare(
        `INSERT INTO lobbies (host, stake, invite_only, lock_minutes, status, created_at, expires_at, channel_id)
         VALUES (?, ?, ?, ?, 'open', ?, ?, ?) RETURNING id`,
      )
      .bind(host, input.stake, inviteOnly ? 1 : 0, lockMinutes, now(), new Date(Date.now() + LOBBY_MINUTES * 60_000).toISOString(), input.channelId ?? null)
      .first<{ id: number }>();
    id = row!.id;
    await db().batch(
      [...seats].map(([playerId, s]) =>
        db()
          .prepare("INSERT INTO lobby_players (lobby_id, player_id, username, name, state) VALUES (?, ?, ?, ?, ?)")
          .bind(id, playerId, s.username, s.name, s.state),
      ),
    );
  } catch (error) {
    // The host has no seat, so closing the lobby wouldn't refund them.
    if (input.stake) await credit(host, input.stake).run();
    if (id) await db().prepare("UPDATE lobbies SET status = 'cancelled' WHERE id = ?").bind(id).run();
    throw error;
  }
  return lobbyView(id);
}

export async function joinLobby(id: number, user: string): Promise<LobbyView> {
  await housekeeping();
  const username = user.toLowerCase();
  const lobby = await lobbyRow(id);
  assertOpen(lobby);
  const playerId = identityOf(username, await loadPlayerDirectory()).id;
  const seat = await db()
    .prepare("SELECT * FROM lobby_players WHERE lobby_id = ? AND player_id = ?")
    .bind(id, playerId)
    .first<LobbyPlayerRow>();
  if (seat?.state === "joined" && seat.username) throw new BetError("You're already in");
  if (lobby.invite_only && !seat) throw new BetError("You're not invited to this one. Start your own with /play", 403);

  if (lobby.stake) await debit(username, lobby.stake);
  // Checks everything again as it takes the seat, since someone else may have
  // pressed a button in the meantime. Someone typed in as a guest can claim their seat.
  const res = await db()
    .prepare(
      `INSERT INTO lobby_players (lobby_id, player_id, username, name, state)
       SELECT ?1, ?2, ?3, ?3, 'joined' FROM lobbies l
        WHERE l.id = ?1 AND l.status = 'open' AND l.expires_at > ?4
          AND (SELECT COUNT(*) FROM lobby_players WHERE lobby_id = ?1 AND state = 'joined' AND player_id != ?2) < ${MAX_PLAYERS}
       ON CONFLICT (lobby_id, player_id) DO UPDATE SET username = excluded.username, name = excluded.name, state = 'joined'
        WHERE lobby_players.state != 'joined' OR lobby_players.username IS NULL`,
    )
    .bind(id, playerId, username, now())
    .run();
  if (!res.meta.changes) {
    if (lobby.stake) await credit(username, lobby.stake).run();
    assertOpen(await lobbyRow(id));
    const again = await db()
      .prepare("SELECT state FROM lobby_players WHERE lobby_id = ? AND player_id = ?")
      .bind(id, playerId)
      .first<{ state: string }>();
    throw new BetError(again?.state === "joined" ? "You're already in" : "That game is full");
  }
  return lobbyView(id);
}

/** Decline an invite, or leave after joining. When the host leaves, the lobby is called off. */
export async function leaveLobby(id: number, user: string): Promise<LobbyView> {
  await housekeeping();
  const username = user.toLowerCase();
  const lobby = await lobbyRow(id);
  assertOpen(lobby);
  if (lobby.host === username) {
    const [, closed] = await db().batch([
      refundLobby(id, "open"),
      db().prepare("UPDATE lobbies SET status = 'cancelled', settled_at = ? WHERE id = ? AND status = 'open'").bind(now(), id),
    ]);
    if (!closed.meta.changes) assertOpen(await lobbyRow(id));
    return lobbyView(id);
  }
  // Both statements look at the same state in one transaction, so the refund
  // happens exactly when a joined player leaves an open lobby.
  const [, left] = await db().batch([
    db()
      .prepare(
        `UPDATE bettors SET balance = balance + ?1 WHERE username = ?2 AND EXISTS (
           SELECT 1 FROM lobby_players p JOIN lobbies l ON l.id = p.lobby_id
            WHERE l.id = ?3 AND l.status = 'open' AND p.username = ?2 AND p.state = 'joined')`,
      )
      .bind(lobby.stake, username, id),
    db()
      .prepare(
        `UPDATE lobby_players SET state = 'declined' WHERE lobby_id = ?1 AND username = ?2 AND state != 'declined'
           AND EXISTS (SELECT 1 FROM lobbies WHERE id = ?1 AND status = 'open')`,
      )
      .bind(id, username),
  ]);
  if (!left.meta.changes) {
    assertOpen(await lobbyRow(id));
    throw new BetError("You're not in this one");
  }
  return lobbyView(id);
}

/**
 * The lines this lobby would open with if everyone invited joins. Only a
 * preview: bets open when the game starts, priced for whoever is in by then.
 */
export async function previewLobby(id: number): Promise<{ lobby: LobbyView; board: Board }> {
  await housekeeping();
  assertOpen(await lobbyRow(id));
  const [lobby, games, dir] = await Promise.all([lobbyView(id), getAllGames(), loadPlayerDirectory()]);
  const names = lobby.players.filter((p) => p.state !== "declined").map((p) => p.name);
  if (names.length < 2) throw new BetError("There are no odds until a second player joins");
  if (names.length > MAX_PLAYERS) throw new BetError(`Wingspan seats at most ${MAX_PLAYERS} players`);
  return { lobby, board: buildBoard(games, dir, names) };
}

/** Start the game with whoever is in: opens their betting table. */
export async function startLobby(id: number, user: string): Promise<{ lobby: LobbyView; table: TableView; existing: boolean }> {
  await housekeeping();
  const lobby = await lobbyRow(id);
  assertOpen(lobby);

  // Claim it first, so nobody can join or leave while the table opens.
  const claim = await db()
    .prepare("UPDATE lobbies SET status = 'started' WHERE id = ? AND status = 'open' AND expires_at > ?")
    .bind(id, now())
    .run();
  if (!claim.meta.changes) {
    assertOpen(await lobbyRow(id));
    throw new BetError("That lobby is closed");
  }
  try {
    const { results: players } = await db()
      .prepare("SELECT * FROM lobby_players WHERE lobby_id = ? AND state = 'joined' ORDER BY rowid")
      .bind(id)
      .all<LobbyPlayerRow>();
    if (!players.some((p) => p.username === user.toLowerCase())) throw new BetError("Only someone who's in can start the game", 403);
    if (players.length < 2) throw new BetError("You need at least two players to start");
    if (lobby.stake && players.filter((p) => p.username).length < 2) {
      throw new BetError("Nobody else has put in for the pot yet");
    }
    const { table, existing } = await openTable(lobby.host, players.map((p) => p.name), lobby.lock_minutes, lobby.channel_id);
    await db().prepare("UPDATE lobbies SET table_id = ? WHERE id = ?").bind(table.id, id).run();
    return { lobby: await lobbyView(id), table, existing };
  } catch (error) {
    await db().prepare("UPDATE lobbies SET status = 'open' WHERE id = ? AND status = 'started' AND table_id IS NULL").bind(id).run();
    throw error;
  }
}

// -------------------------------------------------------------- the bot's post

export async function setLobbyMessage(id: number, messageId: string) {
  await db().prepare("UPDATE lobbies SET message_id = ? WHERE id = ?").bind(messageId, id).run();
}

/** Expired lobbies whose posts still have their buttons. */
export async function unannouncedClosedLobbies(): Promise<LobbyView[]> {
  await housekeeping();
  const { results } = await db().prepare("SELECT id FROM lobbies WHERE closed_announced = 0 ORDER BY id").all<{ id: number }>();
  return Promise.all(results.map((r) => lobbyView(r.id)));
}

export async function markLobbyClosedAnnounced(id: number) {
  await db().prepare("UPDATE lobbies SET closed_announced = 1 WHERE id = ?").bind(id).run();
}
