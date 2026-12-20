import 'server-only';

import { randomUUID } from 'node:crypto';
import { db } from '@/lib/db';
import { createTransaction } from '@/lib/actions/transaction.actions';
import type { PoolClient } from 'pg';
import type { User } from '@/lib/types';
import type { TransactionTypeCode } from '@/lib/utils';
import {
    congoleseMobileNumber, createWonyaPayment, getWonyaPayment, wonyaConfigured, WonyaRejected, WonyaHttpError,
    type WonyaPayment, type WonyaRequest,
} from '@/services/wonya';

import { isRdc } from './rdc';
import { PAYOUT_SUSPENSE_WALLET_ID } from './payout-suspense';
import { MOBILE_MONEY_PAYOUT_MINIMUM } from './mobile-money-limits';
import { legacyPaymentReference, publicPaymentReference } from './public-mobile-money';

type WonyaTransaction = {
    id: number;
    deposit_attempt?: boolean;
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
        paymentFailureCode?: string;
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
    submission?: 'accepted' | 'unconfirmed';
    message?: string;
    error?: string;
};

function failureMessage(code?: string) {
    switch (code) {
        case 'invalid_payment': return 'Vérifie le numéro Mobile Money, le montant et la devise.';
        case 'insufficient_balance': return 'Le service dispose d’un solde insuffisant dans cette devise.';
        case 'invalid_api_token':
        case 'insufficient_scope': return 'Le service Mobile Money est temporairement indisponible.';
        default: return 'Le paiement Mobile Money n’a pas abouti.';
    }
}

function paymentResult(transaction: WonyaTransaction) {
    const failed = ['Failed', 'Reversed'].includes(transaction.status);
    const submission: WonyaResult['submission'] = transaction.status === 'Pending'
        ? transaction.metadata.externalReference ? 'accepted' : 'unconfirmed'
        : undefined;
    const error = failed ? failureMessage(transaction.metadata.paymentFailureCode) : undefined;
    return {
        success: !failed,
        status: failed ? 'Failed' : transaction.status,
        transactionId: transaction.deposit_attempt && transaction.status !== 'Completed'
            ? undefined : publicPaymentReference(transaction.reference_code),
        reference: publicPaymentReference(transaction.reference_code),
        amount: Number(transaction.amount),
        currency: transaction.currency,
        fee: Number(transaction.fee || 0),
        creditedAmount: transaction.metadata.creditedAmount,
        submission,
        message: error || (submission === 'accepted'
            ? (transaction.metadata.wonyaType === 'C2B'
                ? 'Demande envoyée. Confirme le paiement sur ton téléphone si une confirmation est demandée.'
                : 'Retrait envoyé. Confirmation du transfert en cours.')
            : submission === 'unconfirmed' ? 'Envoi en cours de vérification. Consulte cette demande avant de réessayer.' : undefined),
        error,
    };
}

function paymentTable(payment: WonyaTransaction) {
    return payment.deposit_attempt ? 'mobile_money_deposit_attempts' : 'transactions';
}

async function findPayment(
    connection: Pick<PoolClient, 'query'> | typeof db,
    reference: string,
    alternate: string,
    userId?: number
) {
    const ownerFilter = userId === undefined ? '' : 'AND sender_id = $3';
    const params = userId === undefined ? [reference, alternate] : [reference, alternate, userId];
    const { rows } = await connection.query(
        `SELECT *, true AS deposit_attempt FROM mobile_money_deposit_attempts
         WHERE reference_code IN ($1, $2) ${ownerFilter} ORDER BY id LIMIT 1`,
        params
    );
    if (rows[0]) return rows[0] as WonyaTransaction;
    const legacy = await connection.query(
        `SELECT * FROM transactions WHERE reference_code IN ($1, $2)
         AND metadata->>'channel' = 'WONYA' ${ownerFilter} ORDER BY id LIMIT 1`,
        params
    );
    return (legacy.rows[0] as WonyaTransaction | undefined) || null;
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
    /** Informations ajoutées au paiement (ex. financement par un compte groupe). Ne remplace jamais channel/wonyaType. */
    extraMetadata?: Record<string, unknown>;
}): Promise<WonyaResult> {
    const { user, type, typeCode, amount, currency, operator, requestId, partnerPayment = false } = input;
    if (!partnerPayment && !isRdc(user.country)) {
        return { success: false, error: 'Le Mobile Money RDC est disponible pour les profils RDC.' };
    }
    if (!wonyaConfigured()) {
        console.error('[Wonya] Jeton API absent dans le processus Web.');
        return { success: false, error: 'Service Mobile Money indisponible.' };
    }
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
        const existing = await findPayment(connection, reference, legacyReference, user.id);
        if (existing) {
            transaction = existing;
            if (Number(transaction.amount) !== amount || transaction.currency !== currency ||
                transaction.metadata.phoneNumber !== phoneNumber || Boolean(transaction.metadata.partnerPayment) !== partnerPayment) {
                await connection.query('ROLLBACK');
                return { success: false, error: 'Cette clé correspond à une autre demande.' };
            }
        } else if (type === 'C2B') {
            const saved = await connection.query<WonyaTransaction>(
                `INSERT INTO mobile_money_deposit_attempts
                    (reference_code, sender_id, sender_wallet_id, amount, currency, description, metadata)
                 SELECT $1, user_id, id_wallet, $4, $5, $6, $7::jsonb
                 FROM wallets WHERE user_id = $2 AND id_wallet = $3
                 RETURNING *, true AS deposit_attempt`,
                [reference, user.id, user.id_wallet, amount, currency, description, JSON.stringify({
                    channel: 'WONYA', wonyaType: type, method: 'mobile_money', phoneNumber, operator, partnerPayment,
                })]
            );
            if (!saved.rows[0]) {
                await connection.query('ROLLBACK');
                return { success: false, error: 'Portefeuille CashPay introuvable.' };
            }
            transaction = saved.rows[0];
        } else {
            const result = await createTransaction({
                user, typeCode, amount, currency, description, connection,
                status: 'Pending',
                referenceCode: reference,
                metadata: { ...(input.extraMetadata ?? {}), channel: 'WONYA', wonyaType: type, method: 'mobile_money', phoneNumber, operator, partnerPayment },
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
        console.error('[Wonya] Préparation impossible', {
            reference, code: (error as { code?: string }).code,
        });
        return { success: false, error: 'Impossible de préparer la demande Mobile Money.' };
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

function isFailedStatus(status?: string) {
    return ['failed', 'cancelled', 'canceled', 'expired'].includes(status || '');
}

async function settleWonyaPayment(
    transaction: WonyaTransaction,
    payment: WonyaPayment | null,
    failure?: WonyaRejected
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
    const failed = Boolean(failure) || isFailedStatus(status);
    const table = paymentTable(transaction);
    const connection = await db.getConnection();

    try {
        await connection.query('BEGIN');
        const { rows: [locked] } = await connection.query<WonyaTransaction>(
            `SELECT *, $2::boolean AS deposit_attempt FROM ${table} WHERE id = $1 AND metadata->>'channel' = 'WONYA' FOR UPDATE`,
            [transaction.id, Boolean(transaction.deposit_attempt)]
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
                // Paiement financé par un compte groupe : l'échec rend les fonds au groupe (et non à l'administrateur).
                const gf = locked.metadata.groupFunding as { groupWalletId?: string; groupId?: number } | undefined;
                if (gf?.groupWalletId && failed) {
                    const back = Number(locked.amount) + Number(fee);
                    const out = await connection.query(
                        `UPDATE wallets SET balances = jsonb_set(COALESCE(balances, '{}'::jsonb), ARRAY[$1::text],
                            to_jsonb(COALESCE((balances ->> $1)::numeric, 0) - $2::numeric))
                         WHERE user_id = $3 AND id_wallet = $4 AND COALESCE((balances ->> $1)::numeric, 0) >= $2::numeric`,
                        [locked.currency, back, locked.sender_id, locked.sender_wallet_id]
                    );
                    if (out.rowCount === 1) {
                        await connection.query(
                            `UPDATE wallets SET balances = jsonb_set(COALESCE(balances, '{}'::jsonb), ARRAY[$1::text],
                                to_jsonb(COALESCE((balances ->> $1)::numeric, 0) + $2::numeric)) WHERE id_wallet = $3`,
                            [locked.currency, back, gf.groupWalletId]
                        );
                        await connection.query(
                            `INSERT INTO group_transactions (group_id, user_id, type, amount, currency, description, destination)
                             VALUES ($1, $2, 'refund', $3, $4, $5, $6)`,
                            [gf.groupId, locked.sender_id, back, locked.currency,
                                'Remboursement : décaissement Mobile Money non abouti', String(locked.metadata.phoneNumber || '')]
                        );
                    } else {
                        console.error('[Wonya] Remboursement groupe impossible (fonds déjà utilisés)', locked.reference_code);
                    }
                }
            }
        }
        const details = JSON.stringify({
            ...metadata,
            ...(failed && { failure_reason: failure?.message || 'Paiement refusé par Wonya Code.', paymentFailureCode: failure?.code }),
        });
        if (successful && locked.deposit_attempt) {
            await connection.query(
                `INSERT INTO transactions
                    (reference_code, type_code, status, amount, currency, fee, description, sender_id, sender_wallet_id, metadata)
                 VALUES ($1, 'DP', 'Completed', $2, $3, 0, $4, $5, $6, $7::jsonb || $8::jsonb)`,
                [locked.reference_code, locked.amount, locked.currency, locked.description,
                    locked.sender_id, locked.sender_wallet_id, JSON.stringify(locked.metadata), details]
            );
        }
        const { rows: [updated] } = await connection.query<WonyaTransaction>(
            `UPDATE ${table} SET status = $2, metadata = metadata || $3::jsonb WHERE id = $1
             RETURNING *, $4::boolean AS deposit_attempt`,
            [locked.id, localStatus, details, Boolean(locked.deposit_attempt)]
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
            `UPDATE ${paymentTable(transaction)}
             SET metadata = metadata || jsonb_build_object('wonyaSubmittedAt', NOW())
             WHERE id = $1 AND status = 'Pending' AND NOT (metadata ? 'wonyaSubmittedAt')`,
            [transaction.id]
        );
        if (claim.rowCount !== 1) return paymentResult(transaction);

        console.info('[Wonya] Soumission', transaction.reference_code, transaction.metadata.wonyaType, transaction.currency);
        const payment = await createWonyaPayment({
            reference: transaction.reference_code,
            amount: Number(transaction.amount),
            currency: transaction.currency,
            type: transaction.metadata.wonyaType,
            phoneNumber: transaction.metadata.phoneNumber,
            description: transaction.description,
        });
        verifyWonyaPayment(transaction, payment);
        console.info('[Wonya] Demande reçue', transaction.reference_code, payment.status);
        // Conserver l’identifiant avant toute confirmation et suivre le résultat avec le GET.
        return paymentResult(await settleWonyaPayment(transaction, { ...payment, status: 'pending' }));
    } catch (error) {
        if (error instanceof WonyaHttpError) {
            console.warn('[Wonya] Réponse API', transaction.reference_code, error.status, error.code);
        }
        if (error instanceof WonyaRejected) {
            try {
                return paymentResult(await settleWonyaPayment(transaction, null, error));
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
    const transaction = await findPayment(db, reference, legacyPaymentReference(reference), userId);
    return transaction && Boolean(transaction.metadata.partnerPayment) === partnerPayment ? refreshWonyaPayment(transaction) : null;
}

export async function reconcileWonyaTransactions() {
    if (!wonyaConfigured()) throw new Error('Wonya Code est indisponible.');
    const batches = await Promise.all((['mobile_money_deposit_attempts', 'transactions'] as const).map(async table => {
        const { rows } = await db.query(
            `WITH batch AS (
                SELECT id FROM ${table}
                WHERE status = 'Pending' AND metadata->>'channel' = 'WONYA'
                  AND (metadata ? 'externalReference' OR NOT (metadata ? 'wonyaSubmittedAt'))
                ORDER BY metadata->>'wonyaCheckedAt' NULLS FIRST, id
                LIMIT 10 FOR UPDATE SKIP LOCKED
             )
             UPDATE ${table} AS t
             SET metadata = t.metadata || jsonb_build_object('wonyaCheckedAt', NOW())
             FROM batch WHERE t.id = batch.id RETURNING t.*, $1::boolean AS deposit_attempt`,
            [table === 'mobile_money_deposit_attempts']
        );
        return rows as WonyaTransaction[];
    }));
    const rows = batches.flat();
    let finalized = 0;
    for (let index = 0; index < rows.length; index += 5) {
        const results = await Promise.all(rows.slice(index, index + 5).map(refreshWonyaPayment));
        finalized += results.filter(result => result.status !== 'Pending').length;
    }
    const { rows: [unresolved] } = await db.query(
        `SELECT count(*)::integer AS count FROM (
             SELECT status, metadata FROM transactions WHERE status = 'Pending'
             UNION ALL
             SELECT status, metadata FROM mobile_money_deposit_attempts WHERE status = 'Pending'
         ) AS pending
         WHERE status = 'Pending' AND metadata->>'channel' = 'WONYA'
           AND metadata ? 'wonyaSubmittedAt' AND NOT (metadata ? 'externalReference')
           AND (metadata->>'wonyaSubmittedAt')::timestamptz < NOW() - INTERVAL '1 minute'`
    );
    return { checked: rows.length, finalized, awaitingProviderReference: unresolved.count };
}

export async function reconcileWonyaPaymentById(
    id: string,
    reference?: string,
    expectedStatus?: 'successful' | 'failed'
) {
    // Le callback indique la référence à rechercher ; le GET authentifié confirme le résultat.
    const payment = reference ? null : await getWonyaPayment(id);
    const key = reference || payment.merchantReference;
    const transaction = await findPayment(db, key, legacyPaymentReference(key));
    if (!transaction) return null;
    if (transaction.status !== 'Pending') return paymentResult(transaction);
    const latest = payment || await getWonyaPayment(id);
    if ((expectedStatus === 'successful' && latest.status !== 'successful') ||
        (expectedStatus === 'failed' && !isFailedStatus(latest.status))) {
        throw new Error('Statut du callback non confirmé par la consultation.');
    }
    return paymentResult(await settleWonyaPayment(transaction, latest));
}
