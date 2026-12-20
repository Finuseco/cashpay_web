-- Dépôts vers un compte groupe : traçabilité du déposant (idempotent)
ALTER TABLE group_transactions ADD COLUMN IF NOT EXISTS depositor_name TEXT;
ALTER TABLE group_transactions ADD COLUMN IF NOT EXISTS depositor_phone TEXT;
ALTER TABLE group_transactions ADD COLUMN IF NOT EXISTS agent_id INTEGER;
ALTER TABLE group_transactions ADD COLUMN IF NOT EXISTS channel TEXT;
