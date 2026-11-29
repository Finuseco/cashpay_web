import 'server-only';
import type { PoolClient } from 'pg';

export const OTP_LOCKED = 'Trop de tentatives. Réessaie dans 15 minutes.';
export const OTP_INVALID = 'Le code est invalide ou a expiré.';

export async function otpLocked(connection: PoolClient, scope: string, subject: string) {
    await connection.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`cashpay-otp:${scope}:${subject}`]);
    const { rows } = await connection.query(
        `SELECT 1 FROM cashpay_otp_attempts
         WHERE scope = $1 AND subject = $2 AND failures >= 3 AND expires_at > NOW()`, [scope, subject]
    );
    return rows.length > 0;
}

export async function recordOtpFailure(connection: PoolClient, scope: string, subject: string) {
    const { rows: [row] } = await connection.query(
        `INSERT INTO cashpay_otp_attempts (scope, subject, failures, expires_at)
         VALUES ($1, $2, 1, NOW() + INTERVAL '15 minutes')
         ON CONFLICT (scope, subject) DO UPDATE
         SET failures = CASE WHEN cashpay_otp_attempts.expires_at <= NOW() THEN 1
                        ELSE LEAST(cashpay_otp_attempts.failures + 1, 3) END,
             expires_at = CASE WHEN cashpay_otp_attempts.expires_at <= NOW() OR cashpay_otp_attempts.failures = 2
                          THEN NOW() + INTERVAL '15 minutes' ELSE cashpay_otp_attempts.expires_at END
         RETURNING failures`, [scope, subject]
    );
    return row.failures >= 3 ? OTP_LOCKED : OTP_INVALID;
}

export function clearOtpFailures(connection: PoolClient, scope: string, subject: string) {
    return connection.query('DELETE FROM cashpay_otp_attempts WHERE scope = $1 AND subject = $2', [scope, subject]);
}
