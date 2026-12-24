/**
 * Player directory: maps Discord usernames to Wingspan in-game names.
 * Backed by the D1 `player_aliases` table (replaces players.json and the
 * hardcoded map). Load it once per request, then use the sync helpers.
 */
import { env } from "cloudflare:workers";

export interface PlayerIdentity {
  discordUsername: string | null;
  wingspanNames: string[];
  isRegistered: boolean;
}

// Discord usernames compare case-insensitively and ignore a leading dot,
// matching how the Discord bot has always looked them up.
const normDiscord = (name: string) => name.toLowerCase().replace(/^\.+/, "");

export class PlayerDirectory {
  private byDiscord = new Map<string, { discordUsername: string; names: string[] }>();
  private byWingspan = new Map<string, string>();

  constructor(rows: { wingspan_name: string; discord_username: string }[]) {
    for (const row of rows) {
      const key = normDiscord(row.discord_username);
      if (!this.byDiscord.has(key)) this.byDiscord.set(key, { discordUsername: row.discord_username, names: [] });
      this.byDiscord.get(key)!.names.push(row.wingspan_name);
      this.byWingspan.set(row.wingspan_name.toLowerCase(), row.discord_username);
    }
  }

  getDiscordUsername(wingspanName: string): string | null {
    return this.byWingspan.get(wingspanName.toLowerCase()) ?? null;
  }

  getWingspanNames(discordUsername: string): string[] {
    return this.byDiscord.get(normDiscord(discordUsername))?.names ?? [];
  }

  getAllDiscordUsers(): string[] {
    return [...this.byDiscord.values()].map((u) => u.discordUsername);
  }

  isDiscordUser(name: string): boolean {
    return this.byDiscord.has(normDiscord(name));
  }

  getAllWingspanNames(): string[] {
    return [...this.byWingspan.keys()]
      .map((lower) => this.getCanonicalCase(lower))
      .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }

  /** Map a parsed name to the player's canonical (first) Wingspan name, if known. */
  canonicalName(wingspanName: string): string {
    const discord = this.getDiscordUsername(wingspanName);
    return discord ? this.getWingspanNames(discord)[0] : wingspanName;
  }

  resolvePlayerIdentity(name: string): PlayerIdentity {
    const user = this.byDiscord.get(normDiscord(name));
    if (user) return { discordUsername: user.discordUsername, wingspanNames: user.names, isRegistered: true };
    const discordUsername = this.getDiscordUsername(name);
    if (discordUsername) {
      return { discordUsername, wingspanNames: this.getWingspanNames(discordUsername), isRegistered: true };
    }
    return { discordUsername: null, wingspanNames: [name], isRegistered: false };
  }

  /** The `players.json` shape ScoreBird expects: { discord: { "wingspan name": [...] } }. */
  toScoreBirdJson(): Record<string, { "wingspan name": string[] }> {
    return Object.fromEntries([...this.byDiscord.values()].map((u) => [u.discordUsername, { "wingspan name": u.names }]));
  }

  private getCanonicalCase(lower: string): string {
    for (const u of this.byDiscord.values()) for (const n of u.names) if (n.toLowerCase() === lower) return n;
    return lower;
  }
}

export async function loadPlayerDirectory(): Promise<PlayerDirectory> {
  const { results } = await env.DB.prepare(
    "SELECT wingspan_name, discord_username FROM player_aliases ORDER BY discord_username, position, created_at"
  ).all<{ wingspan_name: string; discord_username: string }>();
  return new PlayerDirectory(results);
}

/** Register a Wingspan name to a Discord user. Returns false if another user already has it. */
export async function registerAlias(discordUsername: string, wingspanName: string): Promise<
  { ok: true; names: string[] } | { ok: false; reason: "taken"; owner: string }
> {
  // Reuse the stored spelling if this user is already registered (e.g. ".lex22" vs "lex22").
  const before = await loadPlayerDirectory();
  const discord = before.resolvePlayerIdentity(discordUsername).isRegistered && before.isDiscordUser(discordUsername)
    ? before.resolvePlayerIdentity(discordUsername).discordUsername!
    : discordUsername.toLowerCase();
  const existing = await env.DB.prepare("SELECT discord_username FROM player_aliases WHERE wingspan_name = ?")
    .bind(wingspanName)
    .first<{ discord_username: string }>();
  if (existing && normDiscord(existing.discord_username) !== normDiscord(discord)) {
    return { ok: false, reason: "taken", owner: existing.discord_username };
  }
  if (!existing) {
    await env.DB.prepare(
      `INSERT INTO player_aliases (wingspan_name, discord_username, position)
       VALUES (?, ?, (SELECT COALESCE(MAX(position) + 1, 0) FROM player_aliases WHERE discord_username = ?))`
    ).bind(wingspanName, discord, discord).run();
  }
  const dir = await loadPlayerDirectory();
  return { ok: true, names: dir.getWingspanNames(discord) };
}
