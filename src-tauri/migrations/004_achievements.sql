CREATE TABLE achievement_games (
 game_id TEXT PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
 steam_app INTEGER CHECK (steam_app > 0), mode TEXT NOT NULL DEFAULT 'manual' CHECK(mode IN ('manual','automatic')),
 auto_minutes INTEGER CHECK(auto_minutes BETWEEN 2 AND 120), widget INTEGER NOT NULL DEFAULT 1 CHECK(widget IN (0,1)),
 spoilers INTEGER CHECK(spoilers IN (0,1))
);
CREATE TABLE achievements (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
 source TEXT NOT NULL CHECK(source IN ('steam','custom')),
 external_app INTEGER NOT NULL DEFAULT 0,
 external_id TEXT NOT NULL,
 title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
 requirement TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '',
 secret INTEGER NOT NULL DEFAULT 0 CHECK(secret IN (0,1)),
 excluded INTEGER NOT NULL DEFAULT 0 CHECK(excluded IN (0,1)),
 retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0,1)),
 position INTEGER NOT NULL DEFAULT 0,
 rarity REAL CHECK(rarity BETWEEN 0 AND 100),
 icon TEXT, locked_icon TEXT, local_icon TEXT,
 UNIQUE(game_id,source,external_app,external_id)
);
CREATE INDEX achievements_game ON achievements(game_id,source,external_app,retired);
CREATE TABLE achievement_progress (
 achievement_id INTEGER NOT NULL REFERENCES achievements(id) ON DELETE CASCADE,
 method TEXT NOT NULL CHECK(method IN ('manual','automatic','custom')),
 account TEXT NOT NULL DEFAULT '',
 earned_at INTEGER,
 PRIMARY KEY(achievement_id,method,account)
);
CREATE TABLE achievement_unlock_history (
 id INTEGER PRIMARY KEY, achievement_id INTEGER NOT NULL REFERENCES achievements(id) ON DELETE CASCADE,
 method TEXT NOT NULL, account TEXT NOT NULL DEFAULT '', earned_at INTEGER, discovered_at INTEGER NOT NULL
);
CREATE INDEX achievement_history_time ON achievement_unlock_history(method,earned_at);
CREATE TABLE achievement_sync (
 game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE, app INTEGER NOT NULL, account TEXT NOT NULL DEFAULT '',
 schema_at INTEGER, rarity_at INTEGER, progress_at INTEGER, attempt_at INTEGER, error TEXT,
 PRIMARY KEY(game_id,app,account)
);
CREATE TABLE achievement_sync_history (
 id INTEGER PRIMARY KEY,game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
 app INTEGER NOT NULL,account TEXT NOT NULL,attempted_at INTEGER NOT NULL,error TEXT
);
CREATE INDEX achievement_sync_history_game ON achievement_sync_history(game_id,id);
CREATE TABLE achievement_completion (
 id INTEGER PRIMARY KEY, game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('official','customized')), app INTEGER NOT NULL,
 mode TEXT NOT NULL, account TEXT NOT NULL, earned_at INTEGER, detected_at INTEGER NOT NULL, ended_at INTEGER
);
CREATE UNIQUE INDEX achievement_completion_active ON achievement_completion(game_id,kind) WHERE ended_at IS NULL;
PRAGMA user_version=4;
