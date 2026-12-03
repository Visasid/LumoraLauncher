CREATE TABLE session_recaps (
    session_id INTEGER PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    account TEXT NOT NULL DEFAULT '',
    steam_app INTEGER,
    earned_before INTEGER NOT NULL DEFAULT 0,
    total_before INTEGER NOT NULL DEFAULT 0,
    known_unlock INTEGER NOT NULL DEFAULT 0,
    dismissed INTEGER NOT NULL DEFAULT 0 CHECK (dismissed IN (0,1))
);
CREATE INDEX session_recaps_pending ON session_recaps(session_id) WHERE dismissed=0;
CREATE TABLE session_recap_awards (
    session_id INTEGER NOT NULL REFERENCES session_recaps(session_id) ON DELETE CASCADE,
    achievement_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    has_icon INTEGER NOT NULL CHECK(has_icon IN (0,1)),
    rarity REAL,
    counted INTEGER NOT NULL CHECK(counted IN (0,1)),
    earned_at INTEGER NOT NULL,
    PRIMARY KEY(session_id, achievement_id)
);
PRAGMA user_version=5;
