-- /play lobbies: people join, someone presses Start, and a betting table opens
-- for whoever is in. With a stake, everyone who joins puts it in and the top
-- scorer among them takes the pot. Replaces /startgame and new /challenge bets.

CREATE TABLE IF NOT EXISTS lobbies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  host TEXT NOT NULL COLLATE NOCASE,
  stake INTEGER NOT NULL DEFAULT 0,    -- 0: just a game, no pot
  invite_only INTEGER NOT NULL,        -- 0: nobody was tagged, anyone can join
  lock_minutes INTEGER NOT NULL,       -- how long betting stays open after Start
  status TEXT NOT NULL DEFAULT 'open', -- open | started | settled | expired | cancelled | void
  table_id INTEGER REFERENCES bet_tables(id), -- set by Start
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  settled_at TEXT,
  channel_id TEXT,
  message_id TEXT,                     -- the lobby post, so the bot can close it when it expires
  closed_announced INTEGER NOT NULL DEFAULT 1 -- 0 while an expired lobby's post still has its buttons
);

CREATE INDEX IF NOT EXISTS idx_lobbies_status ON lobbies(status, expires_at);
CREATE INDEX IF NOT EXISTS idx_lobbies_table ON lobbies(table_id);

CREATE TABLE IF NOT EXISTS lobby_players (
  lobby_id INTEGER NOT NULL REFERENCES lobbies(id),
  player_id TEXT NOT NULL,             -- identity id, so an alias can't take two seats
  username TEXT COLLATE NOCASE,        -- Discord username; NULL for a typed-in name, who can't stake
  name TEXT NOT NULL,
  state TEXT NOT NULL,                 -- invited | joined | declined
  payout INTEGER NOT NULL DEFAULT 0,   -- share of the pot once settled
  PRIMARY KEY (lobby_id, player_id)
);

CREATE INDEX IF NOT EXISTS idx_lobby_players_user ON lobby_players(username, lobby_id);
