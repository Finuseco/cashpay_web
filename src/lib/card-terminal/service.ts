// Logique des paiements par carte sur terminal agent (NFC / puce).
// La carte et le PIN sont traités uniquement par le SDK certifié du terminal :
// ce service ne reçoit que des montants, des références et le résultat signé du prestataire.
import { randomBytes } from 'node:crypto';

export const CARD_CURRENCIES = ['USD', 'CDF', 'EUR'] as const;
const EXPIRY_MINUTES = 10;

export type CardEventType = 'authorized' | 'captured' | 'declined' | 'reversed';

export type CardEvent = {
  eventId: string;
  type: CardEventType;
  reference: string;
  providerPaymentId: string;
  amount: string;
  currency: string;
  entryMode?: 'contactless' | 'chip' | 'swipe';
  cardBrand?: string;
  cardLast4?: string;
};

type Query = (sql: string, params?: any[]) => Promise<{ rows: any[] }>;
export type Database = {
  query: Query;
  getConnection: () => Promise<{ query: Query; release: () => void }>;
};

export type Agent = { id: number; id_wallet: string };

export class CardTerminalError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const ALLOWED_FIELDS = ['amount', 'currency', 'description', 'terminalId'];

function containsCardNumber(text: string) {
  return (text.match(/\d(?:[ .-]?\d){12,18}/g) || []).some((match) => {
    const digits = match.replace(/\D/g, '').split('').reverse().map(Number);
    return digits.reduce((sum, d, i) => sum + (i % 2 ? (d * 2 > 9 ? d * 2 - 9 : d * 2) : d), 0) % 10 === 0;
  });
}

export function validatePaymentRequest(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new CardTerminalError('Requête invalide.');
  }
  const input = body as Record<string, unknown>;
  // Liste blanche : pan, cvv, pin, expiry, données EMV, etc. sont refusés.
  if (Object.keys(input).some((key) => !ALLOWED_FIELDS.includes(key))) {
    throw new CardTerminalError('Champ non autorisé. N’envoyez jamais de données de carte ni de PIN.');
  }
  const amount = String(input.amount ?? '').trim();
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
    throw new CardTerminalError('Montant invalide.');
  }
  const currency = String(input.currency ?? '').trim().toUpperCase();
  if (!(CARD_CURRENCIES as readonly string[]).includes(currency)) {
    throw new CardTerminalError('Devise non prise en charge.');
  }
  const description = String(input.description ?? '').trim().slice(0, 140);
  const terminalId = String(input.terminalId ?? '').trim().slice(0, 64);
  if (containsCardNumber(`${description} ${terminalId}`)) {
    throw new CardTerminalError('N’écrivez jamais un numéro de carte.');
  }
  return { amount: Number(amount).toFixed(2), currency, description, terminalId };
}

export function publicPayment(row: any) {
  const expired = row.status === 'created' && new Date(row.expires_at).getTime() < Date.now();
  return {
    id: String(row.id),
    reference: row.reference_code,
    status: expired ? 'expired' : row.status,
    amount: Number(row.amount),
    currency: row.currency,
    fee: Number(row.fee),
    netAmount: Math.round((Number(row.amount) - Number(row.fee)) * 100) / 100,
    description: row.description,
    terminalId: row.terminal_id,
    entryMode: row.entry_mode,
    cardBrand: row.card_brand,
    cardLast4: row.card_last4,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

export async function createPayment(
  db: Database,
  agent: Agent,
  provider: string,
  body: unknown,
  idempotencyKey: string,
  feePercent = 0,
) {
  if (!/^[A-Za-z0-9_-]{16,100}$/.test(idempotencyKey)) {
    throw new CardTerminalError('En-tête Idempotency-Key obligatoire (16 à 100 caractères).');
  }
  const input = validatePaymentRequest(body);
  if (!Number.isFinite(feePercent) || feePercent < 0 || feePercent >= 100) {
    throw new CardTerminalError('Frais terminal mal configurés.', 500);
  }
  const reference = `CPT-${randomBytes(10).toString('hex').toUpperCase()}`;
  const inserted = await db.query(
    `INSERT INTO card_terminal_payments
       (reference_code, agent_user_id, agent_wallet_id, idempotency_key, provider, terminal_id,
        amount, currency, fee, description, expires_at)
     VALUES ($1, $2, $3, $4, $5, NULLIF($6, ''), $7::numeric, $8,
        round($7::numeric * $9::numeric / 100, 2), $10, now() + make_interval(mins => $11))
     ON CONFLICT (agent_user_id, idempotency_key) DO NOTHING
     RETURNING *`,
    [reference, agent.id, agent.id_wallet, idempotencyKey, provider, input.terminalId,
      input.amount, input.currency, feePercent, input.description, EXPIRY_MINUTES],
  );
  if (inserted.rows[0]) return { payment: inserted.rows[0], created: true };

  const existing = (await db.query(
    'SELECT * FROM card_terminal_payments WHERE agent_user_id = $1 AND idempotency_key = $2',
    [agent.id, idempotencyKey],
  )).rows[0];
  if (!existing || Number(existing.amount).toFixed(2) !== input.amount || existing.currency !== input.currency) {
    throw new CardTerminalError('Cette Idempotency-Key a déjà servi pour un autre paiement.', 409);
  }
  return { payment: existing, created: false };
}

export async function getPayment(db: Database, agentId: number, id: string) {
  if (!/^\d{1,15}$/.test(id)) throw new CardTerminalError('Paiement introuvable.', 404);
  const row = (await db.query(
    'SELECT * FROM card_terminal_payments WHERE id = $1 AND agent_user_id = $2',
    [id, agentId],
  )).rows[0];
  if (!row) throw new CardTerminalError('Paiement introuvable.', 404);
  return row;
}

export async function listPayments(db: Database, agentId: number) {
  return (await db.query(
    'SELECT * FROM card_terminal_payments WHERE agent_user_id = $1 ORDER BY id DESC LIMIT 50',
    [agentId],
  )).rows;
}

export async function cancelPayment(db: Database, agentId: number, id: string) {
  await getPayment(db, agentId, id);
  const row = (await db.query(
    `UPDATE card_terminal_payments SET status = 'cancelled', updated_at = now()
     WHERE id = $1 AND agent_user_id = $2 AND status = 'created' RETURNING *`,
    [id, agentId],
  )).rows[0];
  if (!row) throw new CardTerminalError('Ce paiement ne peut plus être annulé ici.', 409);
  return row;
}

/**
 * Applique un événement DÉJÀ AUTHENTIFIÉ du prestataire.
 * Seul « captured » crédite le portefeuille de l'agent, une seule fois.
 * Toute incohérence passe en « review » sans mouvement d'argent.
 */
export async function applyProviderEvent(db: Database, provider: string, event: CardEvent) {
  const connection = await db.getConnection();
  try {
    await connection.query('BEGIN');
    // Verrou sur le paiement avant tout : les événements concurrents passent un par un.
    const payment = (await connection.query(
      'SELECT * FROM card_terminal_payments WHERE reference_code = $1 AND provider = $2 FOR UPDATE',
      [event.reference, provider],
    )).rows[0];
    if (!payment) throw new CardTerminalError('Paiement inconnu.', 404);

    const fresh = (await connection.query(
      `INSERT INTO card_terminal_events (provider, event_id, reference_code, event_type)
       VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING event_id`,
      [provider, event.eventId, event.reference, event.type],
    )).rows[0];
    if (!fresh) {
      await connection.query('COMMIT');
      return { status: payment.status as string, duplicate: true };
    }

    let status: string = payment.status;
    let reason: string | null = null;
    let transactionId = payment.transaction_id;
    const open = status === 'created' || status === 'authorized';
    const matches =
      /^\d+(\.\d{1,2})?$/.test(event.amount) &&
      Number(event.amount).toFixed(2) === Number(payment.amount).toFixed(2) &&
      event.currency === payment.currency &&
      (!payment.provider_payment_id || payment.provider_payment_id === event.providerPaymentId);

    if (!matches) {
      status = 'review';
      reason = 'Montant, devise ou identifiant différent chez le prestataire.';
    } else if (event.type === 'authorized') {
      if (status === 'created') status = 'authorized';
      else if (status === 'cancelled' || status === 'declined') {
        status = 'review';
        reason = 'Autorisation reçue après annulation ou refus.';
      }
    } else if (event.type === 'captured') {
      if (open) {
        const credited = await connection.query(
          `UPDATE wallets SET balances = jsonb_set(COALESCE(balances::jsonb, '{}'::jsonb), ARRAY[$1::text],
             to_jsonb(COALESCE((balances::jsonb ->> $1)::numeric, 0) + $2::numeric - $3::numeric), true)
           WHERE user_id = $4 AND id_wallet = $5 RETURNING user_id`,
          [payment.currency, payment.amount, payment.fee, payment.agent_user_id, payment.agent_wallet_id],
        );
        if (credited.rows.length !== 1) throw new CardTerminalError('Portefeuille agent introuvable.', 500);
        transactionId = (await connection.query(
          `INSERT INTO transactions
             (reference_code, type_code, status, amount, currency, fee, description,
              sender_id, sender_wallet_id, metadata)
           VALUES ($1, 'DP_CARD', 'Completed', $2, $3, $4, $5, $6, $7, $8::jsonb) RETURNING id`,
          [payment.reference_code, payment.amount, payment.currency, payment.fee,
            payment.description || 'Paiement par carte sur terminal', payment.agent_user_id,
            payment.agent_wallet_id,
            JSON.stringify({
              channel: 'CARD_TERMINAL',
              provider,
              providerPaymentId: event.providerPaymentId,
              entryMode: event.entryMode ?? null,
              cardLast4: event.cardLast4 ?? null,
            })],
        )).rows[0].id;
        status = 'completed';
      } else if (status === 'cancelled' || status === 'declined') {
        status = 'review';
        reason = 'Débit confirmé après annulation ou refus.';
      }
    } else if (event.type === 'declined') {
      if (open) status = 'declined';
      else if (status === 'completed') {
        status = 'review';
        reason = 'Refus reçu après crédit de l’agent.';
      }
    } else if (event.type === 'reversed') {
      if (status === 'completed') {
        status = 'review';
        reason = 'Annulation ou rejet carte après crédit : traitement manuel.';
      } else if (open) status = 'cancelled';
    }

    await connection.query(
      `UPDATE card_terminal_payments SET status = $2, review_reason = COALESCE($3, review_reason),
         transaction_id = $4, provider_payment_id = COALESCE(provider_payment_id, $5),
         entry_mode = COALESCE($6, entry_mode), card_brand = COALESCE($7, card_brand),
         card_last4 = COALESCE($8, card_last4), updated_at = now()
       WHERE id = $1`,
      [payment.id, status, reason, transactionId, event.providerPaymentId,
        event.entryMode ?? null, event.cardBrand ?? null, event.cardLast4 ?? null],
    );
    await connection.query('COMMIT');
    return { status, duplicate: false };
  } catch (error) {
    await connection.query('ROLLBACK');
    throw error;
  } finally {
    connection.release();
  }
}
