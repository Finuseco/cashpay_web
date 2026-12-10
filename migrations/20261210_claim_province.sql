-- Province de résidence déclarée sur chaque réclamation (Western Union / MoneyGram / Ria).
-- Les agents globaux ne voient que les réclamations de leur province.
ALTER TABLE international_transfer_claims ADD COLUMN IF NOT EXISTS claim_province TEXT;
UPDATE international_transfer_claims cl SET claim_province = NULLIF(TRIM(u.province),'') FROM users u WHERE u.id = cl.user_id AND cl.claim_province IS NULL;
CREATE INDEX IF NOT EXISTS idx_claims_province ON international_transfer_claims (LOWER(TRIM(claim_province)));
