CREATE TABLE music_files (
    file TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    format TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    duration_ms INTEGER,
    provider TEXT NOT NULL DEFAULT 'local' CHECK(provider IN ('local','khinsider')),
    album TEXT,
    album_id TEXT,
    track_id TEXT,
    source_url TEXT,
    artist TEXT,
    added_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX music_hash ON music_files(sha256,format);
CREATE INDEX music_origin ON music_files(provider,album_id,track_id,format);
PRAGMA user_version=6;
