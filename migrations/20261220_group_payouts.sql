-- Décaissements de groupe : clé d'idempotence (une demande = un seul décaissement). Idempotent.
CREATE TABLE IF NOT EXISTS group_payout_requests (
  request_id  TEXT PRIMARY KEY,
  group_id    INTEGER NOT NULL,
  admin_id    INTEGER NOT NULL,
  destination TEXT NOT NULL,
  amount      NUMERIC(20,2) NOT NULL,
  currency    TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'processing',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_group_payout_requests_group ON group_payout_requests (group_id, created_at DESC);
