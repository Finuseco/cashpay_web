-- Envois d'argent via Western Union / MoneyGram / RIA traités par l'agent global de la province (idempotent)
CREATE TABLE IF NOT EXISTS intl_send_requests (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  provider TEXT NOT NULL,
  amount NUMERIC(20,2) NOT NULL,
  fee NUMERIC(20,2) NOT NULL DEFAULT 0,
  currency VARCHAR(10) NOT NULL,
  origin_country TEXT, origin_province TEXT, dest_country TEXT NOT NULL,
  receiver_name TEXT NOT NULL, receiver_id_type TEXT, receiver_id_number TEXT, receiver_phone TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  hold_reference TEXT, tracking_number TEXT, settlement_reference TEXT,
  agent_user_id INTEGER, rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), processed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_intl_send_user ON intl_send_requests(user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_intl_send_scope ON intl_send_requests(LOWER(TRIM(origin_province)), status);
