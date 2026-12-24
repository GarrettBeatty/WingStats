-- Challenges that don't need a /startgame table:
--   duel:   "I outscore you in our next game together", settled by the next
--           uploaded game with both players in it
--   future: one side of a month-long futures line, settled at season end
-- A table challenge works as before. SQLite can't drop NOT NULL from
-- table_id, so the table is rebuilt.

CREATE TABLE challenges_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL DEFAULT 'table', -- table | duel | future
  table_id INTEGER REFERENCES bet_tables(id),
  season TEXT, -- futures challenges: the season the line belongs to
  challenger TEXT NOT NULL COLLATE NOCASE,
  opponent TEXT NOT NULL COLLATE NOCASE,
  selection_id TEXT NOT NULL,
  label TEXT NOT NULL,
  market_title TEXT NOT NULL,
  stake INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | accepted | declined | settled | void
  winner TEXT,
  created_at TEXT NOT NULL,
  accepted_at TEXT,
  settled_at TEXT,
  game_id TEXT,
  channel_id TEXT,
  -- 0 while a settled duel or futures challenge still needs posting in Discord
  announced INTEGER NOT NULL DEFAULT 1
);

INSERT INTO challenges_new (id, kind, table_id, challenger, opponent, selection_id, label, market_title, stake, status, winner, created_at, accepted_at, settled_at)
SELECT id, 'table', table_id, challenger, opponent, selection_id, label, market_title, stake, status, winner, created_at, created_at, settled_at FROM challenges;

DROP TABLE challenges;
ALTER TABLE challenges_new RENAME TO challenges;

CREATE INDEX IF NOT EXISTS idx_challenges_table ON challenges(table_id, status);
CREATE INDEX IF NOT EXISTS idx_challenges_user ON challenges(challenger, opponent);
CREATE INDEX IF NOT EXISTS idx_challenges_open ON challenges(kind, status);
