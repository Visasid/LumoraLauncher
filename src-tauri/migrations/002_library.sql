ALTER TABLE games ADD COLUMN launch_kind TEXT NOT NULL DEFAULT 'exe';
ALTER TABLE games ADD COLUMN tracking_path TEXT;
ALTER TABLE sessions ADD COLUMN seen_at TEXT;
UPDATE sessions SET status='interrupted', ended_at=started_at WHERE status='active';
CREATE UNIQUE INDEX sessions_one_active ON sessions(game_id) WHERE status='active';
PRAGMA user_version = 2;
