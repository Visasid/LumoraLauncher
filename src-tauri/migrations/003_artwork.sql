ALTER TABLE media ADD COLUMN artwork_slot TEXT CHECK (artwork_slot IN ('grid','wide','hero','logo','icon'));
ALTER TABLE media ADD COLUMN thumbnail_path TEXT;
ALTER TABLE media ADD COLUMN animation_path TEXT;
ALTER TABLE media ADD COLUMN credit TEXT;
CREATE UNIQUE INDEX artwork_game_slot ON media(game_id, artwork_slot) WHERE artwork_slot IS NOT NULL;
PRAGMA user_version = 3;
