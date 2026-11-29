CREATE TABLE IF NOT EXISTS cashpay_otp_attempts (
    scope text NOT NULL,
    subject text NOT NULL,
    failures integer NOT NULL CHECK (failures BETWEEN 1 AND 3),
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (scope, subject)
);

CREATE TABLE IF NOT EXISTS cashpay_registration_proofs (
    token_hash text PRIMARY KEY,
    phone text NOT NULL,
    expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS cashpay_registration_proofs_phone_idx
    ON cashpay_registration_proofs (phone);
