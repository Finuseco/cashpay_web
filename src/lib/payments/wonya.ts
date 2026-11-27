import 'server-only';

import { randomUUID } from 'node:crypto';
import { db } from '@/lib/db';
import { createTransaction } from '@/lib/actions/transaction.actions';
import type { User } from '@/lib/types';
import type { TransactionTypeCode } from '@/lib/utils';
import {
    congoleseMobileNumber, createWonyaPayment, getWonyaPayment, wonyaConfigured, WonyaRejected,
    type WonyaPayment, type WonyaRequest,
} from '@/services/wonya';

import { PAYOUT_SUSPENSE_WALLET_ID } from './payout-suspense';
import { MOBILE_MONEY_PAYOUT_MINIMUM } from './mobile-money-limits';
import { legacyPaymentReference, publicPaymentReference } from './public-mobile-money';

type WonyaTransaction = {
    id: number;
    sender_id: number;
    sender_wallet_id: string;
    reference_code: string;
    amount: string;
    currency: WonyaRequest['currency'];
    fee: string;
    status: string;
    description: string;
    metadata: {
        wonyaType: WonyaRequest['type'];
        phoneNumber: string;
        externalReference?: string;
        partnerPayment?: boolean;
        creditedAmount?: number;
    };
};

export type WonyaResult = {
    success: boolean;
    status?: string;
    transactionId?: string;
    reference?: string;
    amount?: number;
    currency?: string;
    fee?: number;
    creditedAmount?: number;
    message?: string;
    error?: string;
};

function paymentResult(transaction: WonyaTransaction) {
    const failed = ['Failed', 'Reversed'].includes(transaction.status);
    return {
        success: !failed,
        status: failed ? 'Failed' : transaction.status,
        transactionId: publicPaymentReference(transaction.reference_code),
        reference: publicPaymentReference(transaction.reference_code),
        amount: Number(transaction.amount),
        currency: transaction.currency,
        fee: Number(transaction.fee || 0),
        creditedAmount: transaction.metadata.creditedAmount,
        message: failed ? 'Le paiement Mobile Money a échoué.' : undefined,
        error: failed ? 'Le paiement Mobile Money a échoué.' : undefined,
    };
}

export async function startWonyaPayment(input: {
    user: User;
    type: WonyaRequest['type'];
    typeCode: TransactionTypeCode;
    amount: number;
    currency: string;
    phoneNumber: string;
    operator: string;
    requestId?: string;
    partnerPayment?: boolean;
}): Promise<WonyaResult> {
    if (!wonyaConfigured()) return { success: false, error: 'Service Mobile Money indisponible.' };
    const { user, type, typeCode, amount, currency, operator, requestId, partnerPayment = false } = input;
    const phoneNumber = typeof input.phoneNumber === 'string' ? congoleseMobileNumber(input.phoneNumber) : null;
    if (!phoneNumber) return { success: false, error: 'Numéro Mobile Money RDC invalide.' };
    if (currency !== 'USD' && currency !== 'CDF') return { success: false, error: 'Devise non supportée (CDF ou USD).' };
    const minimum = MOBILE_MONEY_PAYOUT_MINIMUM[currency];
    if (!Number.isFinite(amount) || amount <= 0 || (type === 'B2C' && amount < minimum)) {
        return { success: false, error: type === 'B2C' ? `Retrait minimum : ${minimum} ${currency}.` : 'Montant invalide.' };
    }
    if (requestId !== undefined && !/^[a-zA-Z0-9_-]{1,64}$/.test(requestId)) {
        return { success: false, error: 'Clé d’idempotence invalide.' };
    }

    const reference = `CP-MM-${type}-${user.id}-${requestId || randomUUID()}`;
    const legacyReference = legacyPaymentReference(reference);
    const description = type === 'C2B' ? 'Dépôt Mobile Money CashPay' : 'Retrait Mobile Money CashPay';
    const connection = await db.getConnection();
    let transaction: WonyaTransaction;
    try {
        await connection.query('BEGIN');
        await connection.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [legacyReference]);
        const existing = await connection.query<WonyaTransaction>(
            "SELECT * FROM transactions WHERE reference_code IN ($1, $2) AND sender_id = $3 AND metadata->>'channel' = 'WONYA' ORDER BY id LIMIT 1",
            [reference, legacyReference, user.id]
        );
        if (existing.rows[0]) {
            transaction = existing.rows[0];
            if (Number(transaction.amount) !== amount || transaction.currency !== currency ||
                transaction.metadata.phoneNumber !== phoneNumber || Boolean(transaction.metadata.partnerPayment) !== partnerPayment) {
                await connection.query('ROLLBACK');
                return { success: false, error: 'Cette clé correspond à une autre demande.' };
            }
        } else {
            const result = await createTransaction({
                user, typeCode, amount, currency, description, connection,
                status: 'Pending',
                referenceCode: reference,
                metadata: { channel: 'WONYA', wonyaType: type, method: 'mobile_money', phoneNumber, operator, partnerPayment },
            });
            if (!result.success) {
                await connection.query('ROLLBACK');
                return { success: false, error: result.error?.startsWith('Solde insuffisant') ? result.error : 'Impossible de préparer le paiement Mobile Money.' };
            }
            const saved = await connection.query<WonyaTransaction>('SELECT * FROM transactions WHERE id = $1', [result.transactionId]);
            transaction = saved.rows[0];
        }
        await connection.query('COMMIT');
    } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
    } finally {
        connection.release();
    }

    return refreshWonyaPayment(transaction);
}

function verifyWonyaPayment(transaction: WonyaTransaction, payment: WonyaPayment) {
    if (payment.merchantReference !== transaction.reference_code ||
        payment.amount !== Number(transaction.amount) ||
        payment.currency !== transaction.currency ||
        (transaction.metadata.wonyaType === 'C2B') !== (payment.kind === 'collection')) {
        throw new Error('La réponse Wonya ne correspond pas à la transaction CashPay.');
    }
}

async function settleWonyaPayment(
    transaction: WonyaTransaction,
    payment: WonyaPayment | null,
    failure?: string
) {
    if (payment) verifyWonyaPayment(transaction, payment);

    const status = payment?.status;
    const metadata: Record<string, unknown> = payment ? {
        externalReference: payment.id,
        provider: payment.provider,
        wonyaStatus: status,
        wonyaCommission: payment.commission,
    } : {};
    const successful = status === 'successful';
    const failed = Boolean(failure) || status === 'failed';
    const connection = await db.getConnection();

    try {
        await connection.query('BEGIN');
        const { rows: [locked] } = await connection.query<WonyaTransaction>(
            "SELECT * FROM transactions WHERE id = $1 AND metadata->>'channel' = 'WONYA' FOR UPDATE",
            [transaction.id]
        );
        if (!locked || locked.status !== 'Pending') {
            await connection.query('COMMIT');
            return locked || transaction;
        }
        if (locked.metadata.externalReference && payment && locked.metadata.externalReference !== payment.id) {
            throw new Error('Identifiant Wonya inattendu.');
        }

        const collection = locked.metadata.wonyaType === 'C2B';
        let localStatus = 'Pending';
        if (successful || failed) {
            localStatus = successful ? 'Completed' : collection ? 'Failed' : 'Reversed';
        }
        if ((successful && collection) || (failed && !collection)) {
            const fee = collection ? '0' : locked.fee || '0';
            const commission = payment?.commission as { projectAmount?: unknown; applied?: unknown } | undefined;
            const amount = collection && locked.metadata.partnerPayment ? commission?.projectAmount : locked.amount;
            if (collection && locked.metadata.partnerPayment && (
                commission?.applied !== true || typeof amount !== 'number' ||
                !Number.isFinite(amount) || amount < 0 || amount > Number(locked.amount)
            )) {
                throw new Error('Montant net partenaire indisponible.');
            }
            const { rowCount } = await connection.query(
                `UPDATE wallets SET balances = jsonb_set(COALESCE(balances, '{}'::jsonb), ARRAY[$1::text],
                    to_jsonb(COALESCE((balances ->> $1)::numeric, 0) + $2::numeric + $3::numeric))
                 WHERE user_id = $4 AND id_wallet = $5`,
                [locked.currency, amount, fee, locked.sender_id, locked.sender_wallet_id]
            );
            if (rowCount !== 1) throw new Error('Portefeuille CashPay introuvable.');
            if (collection && locked.metadata.partnerPayment) metadata.creditedAmount = amount;
            if (!collection) {
                const suspense = await connection.query(
                    `UPDATE wallets SET balances = jsonb_set(COALESCE(balances, '{}'::jsonb), ARRAY[$1::text],
                        to_jsonb(COALESCE((balances ->> $1)::numeric, 0) - $2::numeric - $3::numeric))
                     WHERE id_wallet = $4`,
                    [locked.currency, locked.amount, fee, PAYOUT_SUSPENSE_WALLET_ID]
                );
                if (suspense.rowCount !== 1) throw new Error('Portefeuille de cantonnement introuvable.');
            }
        }
        const { rows: [updated] } = await connection.query<WonyaTransaction>(
            `UPDATE transactions SET status = $2, metadata = metadata || $3::jsonb WHERE id = $1 RETURNING *`,
            [locked.id, localStatus, JSON.stringify({
                ...metadata,
                ...(failed && { failure_reason: failure || 'Paiement refusé par Wonya Code.' }),
            })]
        );
        await connection.query('COMMIT');
        return updated;
    } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
    } finally {
        connection.release();
    }
}

async function refreshWonyaPayment(transaction: WonyaTransaction) {
    if (transaction.status !== 'Pending' || !wonyaConfigured()) return paymentResult(transaction);

    try {
        const externalReference = transaction.metadata.externalReference;
        if (externalReference) {
            return paymentResult(await settleWonyaPayment(transaction, await getWonyaPayment(externalReference)));
        }

        // Une seule soumission automatique. Un résultat réseau ambigu reste en attente.
        const claim = await db.query(
            `UPDATE transactions
             SET metadata = metadata || jsonb_build_object('wonyaSubmittedAt', NOW())
             WHERE id = $1 AND status = 'Pending' AND NOT (metadata ? 'wonyaSubmittedAt')`,
            [transaction.id]
        );
        if (claim.rowCount !== 1) return paymentResult(transaction);

        const payment = await createWonyaPayment({
            reference: transaction.reference_code,
            amount: Number(transaction.amount),
            currency: transaction.currency,
            type: transaction.metadata.wonyaType,
            phoneNumber: transaction.metadata.phoneNumber,
            description: transaction.description,
        });
        verifyWonyaPayment(transaction, payment);
        // Conserver l’identifiant avant toute confirmation et suivre le résultat avec le GET.
        return paymentResult(await settleWonyaPayment(transaction, { ...payment, status: 'pending' }));
    } catch (error) {
        if (error instanceof WonyaRejected) {
            try {
                return paymentResult(await settleWonyaPayment(transaction, null, error.message));
            } catch {
                console.error('[Wonya] Échec du rapprochement du refus', transaction.reference_code);
            }
        } else {
            console.error('[Wonya] Paiement en attente de rapprochement', transaction.reference_code);
        }
        return paymentResult(transaction);
    }
}

export async function getWonyaTransactionStatus(userId: number, reference: string, partnerPayment = false) {
    const { rows: [transaction] }: { rows: WonyaTransaction[] } = await db.query(
        "SELECT * FROM transactions WHERE reference_code IN ($1, $2) AND sender_id = $3 AND metadata->>'channel' = 'WONYA' ORDER BY id LIMIT 1",
        [reference, legacyPaymentReference(reference), userId]
    );
    return transaction && Boolean(transaction.metadata.partnerPayment) === partnerPayment ? refreshWonyaPayment(transaction) : null;
}

export async function reconcileWonyaTransactions() {
    if (!wonyaConfigured()) throw new Error('Wonya Code est indisponible.');
    const { rows }: { rows: WonyaTransaction[] } = await db.query(
        `WITH batch AS (
            SELECT id FROM transactions
            WHERE status = 'Pending' AND metadata->>'channel' = 'WONYA'
              AND (metadata ? 'externalReference' OR NOT (metadata ? 'wonyaSubmittedAt'))
            ORDER BY metadata->>'wonyaCheckedAt' NULLS FIRST, id
            LIMIT 20 FOR UPDATE SKIP LOCKED
        )
        UPDATE transactions AS t
        SET metadata = t.metadata || jsonb_build_object('wonyaCheckedAt', NOW())
        FROM batch WHERE t.id = batch.id RETURNING t.*`
    );
    let finalized = 0;
    for (let index = 0; index < rows.length; index += 5) {
        const results = await Promise.all(rows.slice(index, index + 5).map(refreshWonyaPayment));
        finalized += results.filter(result => result.status !== 'Pending').length;
    }
    const { rows: [unresolved] } = await db.query(
        `SELECT count(*)::integer AS count FROM transactions
         WHERE status = 'Pending' AND metadata->>'channel' = 'WONYA'
           AND metadata ? 'wonyaSubmittedAt' AND NOT (metadata ? 'externalReference')
           AND (metadata->>'wonyaSubmittedAt')::timestamptz < NOW() - INTERVAL '1 minute'`
    );
    return { checked: rows.length, finalized, awaitingProviderReference: unresolved.count };
}

export async function reconcileWonyaPaymentById(id: string, reference?: string) {
    // Le callback indique la référence à rechercher ; le GET authentifié confirme le résultat.
    const payment = reference ? null : await getWonyaPayment(id);
    const { rows: [transaction] }: { rows: WonyaTransaction[] } = await db.query(
        "SELECT * FROM transactions WHERE reference_code = $1 AND metadata->>'channel' = 'WONYA'",
        [reference || payment.merchantReference]
    );
    if (!transaction) return null;
    if (transaction.status !== 'Pending') return paymentResult(transaction);
    return paymentResult(await settleWonyaPayment(transaction, payment || await getWonyaPayment(id)));
}
