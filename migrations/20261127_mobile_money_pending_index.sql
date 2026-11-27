-- Exécuter directement avec psql, hors d'une transaction englobante.
CREATE INDEX CONCURRENTLY IF NOT EXISTS transactions_mobile_money_pending_idx
    ON transactions ((metadata->>'wonyaCheckedAt'), id)
    WHERE status = 'Pending' AND metadata->>'channel' = 'WONYA';
