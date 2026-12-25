-- OnChat : appels payants (USD / EUR uniquement)
CREATE TABLE IF NOT EXISTS call_billing_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  rate_usd NUMERIC(10,4) NOT NULL DEFAULT 0.20,        -- prix par minute en USD
  rate_eur NUMERIC(10,4) NOT NULL DEFAULT 0.16,        -- prix par minute en EUR
  network_percent NUMERIC(5,2) NOT NULL DEFAULT 15,    -- part du réseau en %, le reste va au bénéficiaire
  min_billable_seconds INTEGER NOT NULL DEFAULT 5,     -- sous cette durée : aucun débit
  enforce_payment BOOLEAN NOT NULL DEFAULT FALSE,      -- TRUE : tout appel direct doit être payant
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO call_billing_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS call_billing (
  id BIGSERIAL PRIMARY KEY,
  call_id TEXT NOT NULL UNIQUE,
  payer_id INTEGER NOT NULL,
  payee_id INTEGER NOT NULL,
  currency VARCHAR(3) NOT NULL,
  rate_per_minute NUMERIC(10,4) NOT NULL,
  network_percent NUMERIC(5,2) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',       -- pending | billed | waived | capped | failed
  seconds INTEGER NOT NULL DEFAULT 0,
  total NUMERIC(14,2) NOT NULL DEFAULT 0,              -- débité à l'appelant
  commission NUMERIC(14,2) NOT NULL DEFAULT 0,         -- part du réseau
  net NUMERIC(14,2) NOT NULL DEFAULT 0,                -- crédité au bénéficiaire
  reference VARCHAR(64),
  transaction_id INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  billed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS call_billing_payer_idx ON call_billing(payer_id);
CREATE INDEX IF NOT EXISTS call_billing_payee_idx ON call_billing(payee_id);
