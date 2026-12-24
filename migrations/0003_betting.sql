-- Play-money betting. A "table" is a game about to be played: its lineup and
-- the board's markets are frozen when it opens, bets lock at locks_at, and
-- the bets settle against the first matching game uploaded afterwards.

CREATE TABLE IF NOT EXISTS bet_tables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  lineup_key TEXT NOT NULL,          -- sorted player identity ids, '|'-joined
  board TEXT NOT NULL,               -- JSON snapshot: { board, playerIds }
  locks_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', -- open | settled | void
  game_id TEXT,
  settled_at TEXT,
  channel_id TEXT,                   -- Discord channel /startgame ran in
  lock_announced INTEGER NOT NULL DEFAULT 0  -- "bets are locked" posted there
);

CREATE INDEX IF NOT EXISTS idx_bet_tables_status ON bet_tables(status, lineup_key);

-- Seed bankrolls, keyed by Discord username.
CREATE TABLE IF NOT EXISTS bettors (
  username TEXT PRIMARY KEY COLLATE NOCASE,
  balance INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  last_bailout TEXT
);

CREATE TABLE IF NOT EXISTS bets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  table_id INTEGER NOT NULL REFERENCES bet_tables(id),
  username TEXT NOT NULL COLLATE NOCASE,
  legs TEXT NOT NULL,                -- JSON: [{ selectionId, label, marketTitle, probability }]
  stake INTEGER NOT NULL,
  payout INTEGER NOT NULL,           -- returned (stake included) if every leg wins
  status TEXT NOT NULL DEFAULT 'open', -- open | won | lost | void
  created_at TEXT NOT NULL,
  settled_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_bets_table ON bets(table_id);
CREATE INDEX IF NOT EXISTS idx_bets_user ON bets(username, created_at DESC);
