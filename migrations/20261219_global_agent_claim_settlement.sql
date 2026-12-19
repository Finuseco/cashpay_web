-- Règlement des réclamations Western Union & co par l'agent global (idempotent)
ALTER TABLE international_transfer_claims ADD COLUMN IF NOT EXISTS settled_amount NUMERIC(20,2);
ALTER TABLE international_transfer_claims ADD COLUMN IF NOT EXISTS settled_currency TEXT;
ALTER TABLE international_transfer_claims ADD COLUMN IF NOT EXISTS settled_by INTEGER;
ALTER TABLE international_transfer_claims ADD COLUMN IF NOT EXISTS settled_at TIMESTAMPTZ;
ALTER TABLE international_transfer_claims ADD COLUMN IF NOT EXISTS settlement_reference TEXT;
ALTER TABLE international_transfer_claims ADD COLUMN IF NOT EXISTS rejection_reason TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_claim_settlement_ref ON international_transfer_claims (settlement_reference) WHERE settlement_reference IS NOT NULL;
