-- Paiements par carte sur terminal agent. Aucune donnée de carte (PAN, CVV, PIN, piste) n'est stockée.
CREATE TABLE IF NOT EXISTS card_terminal_payments (
    id bigserial PRIMARY KEY,
    reference_code text NOT NULL UNIQUE,
    agent_user_id integer NOT NULL,
    agent_wallet_id text NOT NULL,
    idempotency_key text NOT NULL,
    provider text NOT NULL,
    terminal_id text,
    amount numeric(18,2) NOT NULL CHECK (amount > 0),
    currency text NOT NULL CHECK (currency IN ('USD', 'CDF', 'EUR')),
    fee numeric(18,2) NOT NULL DEFAULT 0 CHECK (fee >= 0 AND fee < amount),
    description text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'created'
        CHECK (status IN ('created', 'authorized', 'completed', 'declined', 'cancelled', 'review')),
    provider_payment_id text,
    entry_mode text CHECK (entry_mode IN ('contactless', 'chip', 'swipe')),
    card_brand text,
    card_last4 text CHECK (card_last4 ~ '^[0-9]{4}$'),
    review_reason text,
    transaction_id bigint,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (agent_user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS card_terminal_payments_agent_idx
    ON card_terminal_payments (agent_user_id, id DESC);

CREATE TABLE IF NOT EXISTS card_terminal_events (
    provider text NOT NULL,
    event_id text NOT NULL,
    reference_code text NOT NULL,
    event_type text NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, event_id)
);
