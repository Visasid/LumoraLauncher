ALTER TABLE games ADD COLUMN playtime_adjustment_seconds INTEGER NOT NULL DEFAULT 0;
PRAGMA user_version = 8;
