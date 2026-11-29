import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import type { User } from '@/lib/types';
import type { PoolClient } from 'pg';
import { db } from '@/lib/db';
import { clearOtpFailures, otpLocked, OTP_LOCKED, recordOtpFailure } from './otp-guard';

const COOKIE = 'cashpay-registration';
const SCOPE = 'registration-phone';
export const REGISTRATION_PROOF_REQUIRED = 'Vérifie ton numéro par SMS ou WhatsApp avant de compléter le profil.';

function phoneKey(phone: unknown) {
    return typeof phone === 'string' ? phone.trim().replace(/^\+/, '') : '';
}

function hash(token: string) {
    return createHash('sha256').update(token).digest('hex');
}

function cookieHash() {
    const token = cookies().get(COOKIE)?.value || '';
    return /^[a-f0-9]{64}$/.test(token) ? hash(token) : null;
}

export async function verifiedRegistrationPhone() {
    const token = cookieHash();
    if (!token) return null;
    const { rows } = await db.query(
        'SELECT phone FROM cashpay_registration_proofs WHERE token_hash = $1 AND expires_at > NOW()', [token]
    );
    return (rows[0]?.phone as string | undefined) || null;
}

export async function consumeRegistrationProof(connection: PoolClient, phone: string) {
    const token = cookieHash();
    if (!token) return false;
    const result = await connection.query(
        'DELETE FROM cashpay_registration_proofs WHERE token_hash = $1 AND phone = $2 AND expires_at > NOW()',
        [token, phoneKey(phone)]
    );
    return result.rowCount === 1;
}

export async function verifyPhoneAndIssueRegistrationProof(phone: string, code: string): Promise<
    { success: true; error: null } | { success: false; error: string }
> {
    const subject = phoneKey(phone);
    if (!/^\d{8,15}$/.test(subject)) return { success: false, error: 'Numéro de téléphone invalide.' };
    const connection = await db.getConnection();
    try {
        await connection.query('BEGIN');
        if (await otpLocked(connection, SCOPE, subject)) {
            await connection.query('ROLLBACK');
            return { success: false, error: OTP_LOCKED };
        }
        const { rows } = await connection.query(
            `SELECT id, code FROM registration_otps WHERE destination IN ($1, $2)
             AND used = false AND expires_at > NOW() ORDER BY id DESC LIMIT 1 FOR UPDATE`,
            [subject, `+${subject}`]
        );
        if (!rows[0] || rows[0].code !== code) {
            const error = await recordOtpFailure(connection, SCOPE, subject);
            await connection.query('COMMIT');
            return { success: false, error };
        }
        await connection.query('UPDATE registration_otps SET used = true WHERE destination IN ($1, $2) AND used = false', [subject, `+${subject}`]);
        await clearOtpFailures(connection, SCOPE, subject);
        await connection.query('DELETE FROM cashpay_registration_proofs WHERE phone = $1', [subject]);
        const token = randomBytes(32).toString('hex');
        await connection.query(
            `INSERT INTO cashpay_registration_proofs (token_hash, phone, expires_at)
             VALUES ($1, $2, NOW() + INTERVAL '20 minutes')`, [hash(token), subject]
        );
        await connection.query('COMMIT');
        cookies().set(COOKIE, token, {
            httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/', maxAge: 1200,
        });
        return { success: true, error: null };
    } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
    } finally {
        connection.release();
    }
}

export function safeRegistrationUser(user: User): User {
    const profile = { ...user };
    for (const key of [
        'pin_hash', 'password_hash', 'totp_secret', 'zoom_refresh_token',
        'api_key', 'api_secret', 'test_api_key', 'test_api_secret',
    ] as const) delete profile[key];
    return profile;
}
