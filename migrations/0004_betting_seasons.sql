-- Monthly seed seasons, season futures, bettor-vs-bettor challenges, and a
-- bailout count for achievements.

ALTER TABLE bettors ADD COLUMN bailouts INTEGER NOT NULL DEFAULT 0;

-- 0 while a settled table's results still need posting in Discord (for games
-- uploaded on the website, where the bot isn't the one replying).
ALTER TABLE bet_tables ADD COLUMN settle_announced INTEGER NOT NULL DEFAULT 1;

-- Small key/value store; 'season' holds the season in progress (YYYY-MM).
CREATE TABLE IF NOT EXISTS betting_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Finished seasons: final standings and the champion.
CREATE TABLE IF NOT EXISTS seasons (
  season TEXT PRIMARY KEY,           -- YYYY-MM
  champion TEXT,
  balance INTEGER,
  standings TEXT NOT NULL,           -- JSON: [{ username, balance }]
  closed_at TEXT NOT NULL,
  announced INTEGER NOT NULL DEFAULT 0
);

-- Single bets on month-long markets (top rating, most games, most wins).
CREATE TABLE IF NOT EXISTS future_bets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  season TEXT NOT NULL,
  username TEXT NOT NULL COLLATE NOCASE,
  selection_id TEXT NOT NULL,
  label TEXT NOT NULL,
  market_title TEXT NOT NULL,
  probability REAL NOT NULL,
  stake INTEGER NOT NULL,
  payout INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', -- open | won | lost
  created_at TEXT NOT NULL,
  settled_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_future_bets_season ON future_bets(season, status);
CREATE INDEX IF NOT EXISTS idx_future_bets_user ON future_bets(username, created_at DESC);

-- Head-to-head bets: the challenger backs a line, the opponent takes the
-- other side, and the winner takes both stakes.
CREATE TABLE IF NOT EXISTS challenges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  table_id INTEGER NOT NULL REFERENCES bet_tables(id),
  challenger TEXT NOT NULL COLLATE NOCASE,
  opponent TEXT NOT NULL COLLATE NOCASE,
  selection_id TEXT NOT NULL,
  label TEXT NOT NULL,
  market_title TEXT NOT NULL,
  stake INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | accepted | declined | settled | void
  winner TEXT,
  created_at TEXT NOT NULL,
  settled_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_challenges_table ON challenges(table_id, status);
CREATE INDEX IF NOT EXISTS idx_challenges_user ON challenges(challenger, opponent);
