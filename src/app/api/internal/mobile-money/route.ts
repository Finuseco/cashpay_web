import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { verifyUserPin } from '@/lib/actions/user.actions';
import { formatUser } from '@/lib/utils';
import { getWonyaTransactionStatus, startWonyaPayment } from '@/lib/payments/wonya';
import { isMobileMoneyReference } from '@/lib/payments/public-mobile-money';

export const dynamic = 'force-dynamic';

const identity = z.object({
    userId: z.number().int().positive(),
    walletId: z.string().min(5).max(128),
    partner: z.boolean(),
});
const bodySchema = z.discriminatedUnion('operation', [
    identity.extend({ operation: z.literal('status'), reference: z.string().max(128) }),
    identity.extend({
        operation: z.enum(['C2B', 'B2C']),
        amount: z.number().positive(),
        currency: z.enum(['CDF', 'USD']),
        phoneNumber: z.string().min(9).max(40),
        operator: z.string().max(40).optional(),
        requestId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
        pin: z.string().regex(/^\d{4}$/).optional(),
    }),
]);

function response(data: unknown, status = 200) {
    return NextResponse.json(data, { status });
}

export async function POST(request: NextRequest) {
    const secret = Buffer.from(process.env.CASHPAY_MOBILE_MONEY_INTERNAL_TOKEN?.trim() || '');
    const provided = Buffer.from(request.headers.get('authorization') || '');
    const expected = Buffer.concat([Buffer.from('Bearer '), secret]);
    if (!secret.length || provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
        return response({ success: false, error: 'Accès refusé.' }, 401);
    }

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return response({ success: false, error: 'Demande Mobile Money invalide.' }, 400);
    const input = parsed.data;

    try {
        const { rows: [row] } = await db.query(
            `SELECT u.*, w.id_wallet AS payment_wallet
             FROM users u JOIN wallets w ON w.user_id = u.id
             WHERE u.id = $1 AND upper(w.id_wallet) = upper($2) AND w.is_group_wallet IS NOT TRUE`,
            [input.userId, input.walletId]
        );
        if (!row || (row.role === 'PartnerB2B') !== input.partner) {
            return response({ success: false, error: 'Portefeuille introuvable.' }, 404);
        }
        if (input.operation === 'status') {
            if (!isMobileMoneyReference(input.reference)) {
                return response({ success: false, error: 'Référence invalide.' }, 400);
            }
            const result = await getWonyaTransactionStatus(input.userId, input.reference, input.partner);
            return result ? response(result) : response({ success: false, error: 'Paiement introuvable.' }, 404);
        }

        if (input.operation === 'B2C' && !input.partner) {
            if (!input.pin || !(await verifyUserPin(input.userId, input.pin)).success) {
                return response({ success: false, error: 'INCORRECT_PIN' }, 401);
            }
        }

        const result = await startWonyaPayment({
            user: formatUser({ ...row, id_wallet: row.payment_wallet }),
            type: input.operation,
            typeCode: input.operation === 'C2B' ? 'DP' : 'WD',
            amount: input.amount,
            currency: input.currency,
            phoneNumber: input.phoneNumber,
            operator: input.operator || 'mobile_money_rdc',
            requestId: input.requestId,
            partnerPayment: input.partner,
        });
        return response(result, result.success ? (result.status === 'Pending' ? 202 : 200) : 400);
    } catch {
        return response({ success: false, error: 'Service Mobile Money temporairement indisponible.' }, 503);
    }
}
