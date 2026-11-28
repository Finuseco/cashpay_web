CREATE TABLE IF NOT EXISTS mobile_money_deposit_attempts (
    id bigserial PRIMARY KEY,
    reference_code text NOT NULL UNIQUE,
    sender_id integer NOT NULL,
    sender_wallet_id text NOT NULL,
    amount numeric NOT NULL CHECK (amount > 0),
    currency text NOT NULL CHECK (currency IN ('USD', 'CDF')),
    fee numeric NOT NULL DEFAULT 0,
    description text NOT NULL,
    status text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Completed', 'Failed')),
    metadata jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mobile_money_deposit_attempts_owner_idx
    ON mobile_money_deposit_attempts (sender_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS mobile_money_deposit_attempts_pending_idx
    ON mobile_money_deposit_attempts ((metadata->>'wonyaCheckedAt'), id)
    WHERE status = 'Pending';
