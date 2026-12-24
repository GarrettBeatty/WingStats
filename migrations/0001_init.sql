-- WingStats schema for Cloudflare D1 (SQLite).
-- Timestamps are ISO-8601 strings; booleans are 0/1.

CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  played_at TEXT NOT NULL,
  player_count INTEGER NOT NULL,
  uploaded_by TEXT NOT NULL DEFAULT 'anonymous',
  image_url TEXT,
  created_at TEXT NOT NULL,
  winning_score INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS player_scores (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  player_name TEXT NOT NULL,
  discord_username TEXT,
  position INTEGER NOT NULL,
  birds INTEGER NOT NULL DEFAULT 0,
  bonus INTEGER NOT NULL DEFAULT 0,
  end_of_round INTEGER NOT NULL DEFAULT 0,
  eggs INTEGER NOT NULL DEFAULT 0,
  cached_food INTEGER NOT NULL DEFAULT 0,
  tucked_cards INTEGER NOT NULL DEFAULT 0,
  nectar INTEGER NOT NULL DEFAULT 0,
  duet_tokens INTEGER NOT NULL DEFAULT 0,
  total_score INTEGER NOT NULL,
  is_winner INTEGER NOT NULL DEFAULT 0,
  played_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_games_played_at ON games(played_at DESC);
CREATE INDEX IF NOT EXISTS idx_player_scores_player ON player_scores(player_name COLLATE NOCASE, played_at DESC);
CREATE INDEX IF NOT EXISTS idx_player_scores_game ON player_scores(game_id);

-- Discord user <-> Wingspan in-game names. Replaces players.json and the
-- hardcoded map in the web app. The lowest position is the canonical name.
CREATE TABLE IF NOT EXISTS player_aliases (
  wingspan_name TEXT PRIMARY KEY COLLATE NOCASE,
  discord_username TEXT NOT NULL COLLATE NOCASE,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_player_aliases_discord ON player_aliases(discord_username, position);
