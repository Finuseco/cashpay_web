-- Relations entre membres (couple, fiançailles, amis, famille). Additif : aucune donnée existante n'est modifiée.
BEGIN;
CREATE TABLE IF NOT EXISTS user_relationships (
    id           SERIAL PRIMARY KEY,
    requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL CHECK (kind IN ('couple','fiances','friend','family')),
    status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined','ended')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    responded_at TIMESTAMPTZ,
    CHECK (requester_id <> target_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS user_relationships_pair_idx
    ON user_relationships (LEAST(requester_id, target_id), GREATEST(requester_id, target_id), kind)
    WHERE status IN ('pending','accepted');
CREATE INDEX IF NOT EXISTS user_relationships_target_idx ON user_relationships (target_id, status);
CREATE INDEX IF NOT EXISTS user_relationships_requester_idx ON user_relationships (requester_id, status);
COMMIT;
