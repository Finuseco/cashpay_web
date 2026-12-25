import { db } from '@/lib/db';
import type { PoolClient } from 'pg';
import { randomBytes } from 'crypto';
import { createNotification } from '@/lib/actions/notification.actions';
import { sendEmail } from '@/services/email';

export const BILLING_CURRENCIES = ['USD', 'EUR'] as const;
export type BillingCurrency = (typeof BILLING_CURRENCIES)[number];

export type BillingSettings = {
  rates: Record<BillingCurrency, number>;
  networkPercent: number;
  minBillableSeconds: number;
  enforcePayment: boolean;
};

const DEFAULTS: BillingSettings = { rates: { USD: 0.2, EUR: 0.16 }, networkPercent: 15, minBillableSeconds: 5, enforcePayment: false };

function round2(n: number) { return Math.round((n + Number.EPSILON) * 100) / 100; }
function parseBalances(raw: any): Record<string, number> {
  try { return typeof raw === 'string' ? JSON.parse(raw) : (raw || {}); } catch { return {}; }
}
export function fmtMoney(v: number, cur: string) { return `${v.toFixed(2)} ${cur}`; }
export function fmtDuration(sec: number) { const s = Math.max(0, Math.round(sec)); return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`; }

export async function getBillingSettings(q: { query: PoolClient['query'] } = db as any): Promise<BillingSettings> {
  try {
    const { rows } = await (q as any).query('SELECT * FROM call_billing_settings WHERE id = 1');
    const r = rows[0];
    if (!r) return DEFAULTS;
    return {
      rates: { USD: Number(r.rate_usd), EUR: Number(r.rate_eur) },
      networkPercent: Number(r.network_percent),
      minBillableSeconds: Number(r.min_billable_seconds),
      enforcePayment: r.enforce_payment === true,
    };
  } catch { return DEFAULTS; }
}

export async function getBalances(userId: number, q: any = db): Promise<Record<string, number>> {
  const { rows } = await q.query('SELECT balances FROM wallets WHERE user_id = $1::integer', [userId]);
  return rows[0] ? parseBalances(rows[0].balances) : {};
}

/** Tarifs, solde et possibilité d'appeler, pour chaque devise internationale. */
export async function quoteCallBilling(userId: number) {
  const settings = await getBillingSettings();
  const balances = await getBalances(userId);
  return {
    success: true,
    networkPercent: settings.networkPercent,
    enforcePayment: settings.enforcePayment,
    options: BILLING_CURRENCIES.map((currency) => {
      const rate = settings.rates[currency];
      const balance = Number(balances[currency] || 0);
      return { currency, ratePerMinute: rate, balance: round2(balance), canCall: rate > 0 && balance >= rate };
    }),
  };
}

/** Appelé dans la transaction de création de l'appel : vérifie le solde et enregistre la facturation à venir. */
export async function attachCallBilling(c: PoolClient, callId: string, payerId: number, payeeId: number, currencyRaw: unknown) {
  const settings = await getBillingSettings(c as any);
  const currency = String(currencyRaw || '').toUpperCase();
  if (!currencyRaw) {
    if (settings.enforcePayment) throw Object.assign(new Error('Choisissez une devise (USD ou EUR) pour appeler.'), { code: 'CURRENCY_REQUIRED' });
    return null;
  }
  if (!(BILLING_CURRENCIES as readonly string[]).includes(currency)) throw new Error('Devise non disponible pour les appels. Choisissez USD ou EUR.');
  const rate = settings.rates[currency as BillingCurrency];
  const balances = await getBalances(payerId, c);
  const balance = Number(balances[currency] || 0);
  if (balance < rate) {
    throw Object.assign(new Error(`Solde insuffisant en ${currency}. Rechargez votre portefeuille pour appeler.`), { code: 'INSUFFICIENT_BALANCE' });
  }
  await c.query(
    `INSERT INTO call_billing (call_id, payer_id, payee_id, currency, rate_per_minute, network_percent)
     VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (call_id) DO NOTHING`,
    [callId, payerId, payeeId, currency, rate, settings.networkPercent]
  );
  return { currency, ratePerMinute: rate, networkPercent: settings.networkPercent, balance };
}

export async function getCallBilling(callId: string, userId: number) {
  const { rows } = await db.query('SELECT * FROM call_billing WHERE call_id = $1', [callId]);
  const r = rows[0];
  if (!r || ![Number(r.payer_id), Number(r.payee_id)].includes(Number(userId))) return null;
  const isPayer = Number(r.payer_id) === Number(userId);
  return {
    callId: r.call_id, status: r.status, currency: r.currency, ratePerMinute: Number(r.rate_per_minute),
    networkPercent: Number(r.network_percent), seconds: Number(r.seconds), total: Number(r.total),
    commission: Number(r.commission), net: Number(r.net), reference: r.reference,
    role: isPayer ? 'payer' : 'payee', amount: isPayer ? Number(r.total) : Number(r.net),
  };
}

/**
 * Facturation unique à la fin de l'appel : débite l'appelant (100 %), crédite le bénéficiaire (part nette)
 * et laisse la commission au réseau. Idempotent : un appel n'est jamais facturé deux fois.
 */
export async function settleCallBilling(callId: string) {
  const c = await db.getConnection();
  let after: null | { b: any; payerName: string; payeeName: string; payerEmail?: string; payeeEmail?: string; payerBalance: number } = null;
  try {
    await c.query('BEGIN');
    const { rows } = await c.query('SELECT * FROM call_billing WHERE call_id = $1 FOR UPDATE', [callId]);
    const b = rows[0];
    if (!b || b.status !== 'pending') { await c.query('COMMIT'); return b ? await getCallBilling(callId, Number(b.payer_id)) : null; }
    const callRes = await c.query('SELECT accepted_at, ended_at, duration_seconds FROM call_logs WHERE id = $1', [callId]);
    const call = callRes.rows[0];
    const settings = await getBillingSettings(c as any);
    const seconds = call?.accepted_at ? Math.max(0, Number(call.duration_seconds || 0)) : 0;

    if (!call?.accepted_at || seconds < settings.minBillableSeconds) {
      await c.query("UPDATE call_billing SET status='waived', seconds=$2, billed_at=NOW() WHERE call_id=$1", [callId, seconds]);
      await c.query('COMMIT');
      return getCallBilling(callId, Number(b.payer_id));
    }

    const rate = Number(b.rate_per_minute);
    const currency = String(b.currency);
    let total = round2((rate * seconds) / 60);
    if (total < 0.01) total = 0.01;

    const payerW = await c.query('SELECT balances, id_wallet FROM wallets WHERE user_id = $1::integer FOR UPDATE', [b.payer_id]);
    const payeeW = await c.query('SELECT balances, id_wallet FROM wallets WHERE user_id = $1::integer FOR UPDATE', [b.payee_id]);
    if (!payerW.rows[0] || !payeeW.rows[0]) {
      await c.query("UPDATE call_billing SET status='failed', seconds=$2 WHERE call_id=$1", [callId, seconds]);
      await c.query('COMMIT');
      return getCallBilling(callId, Number(b.payer_id));
    }
    const payerBal = parseBalances(payerW.rows[0].balances);
    const payeeBal = parseBalances(payeeW.rows[0].balances);
    const available = Number(payerBal[currency] || 0);
    let status = 'billed';
    if (total > available) { total = round2(available); status = 'capped'; }
    if (total <= 0) {
      await c.query("UPDATE call_billing SET status='waived', seconds=$2, billed_at=NOW() WHERE call_id=$1", [callId, seconds]);
      await c.query('COMMIT');
      return getCallBilling(callId, Number(b.payer_id));
    }
    const commission = round2((total * Number(b.network_percent)) / 100);
    const net = round2(total - commission);

    payerBal[currency] = round2(available - total);
    payeeBal[currency] = round2(Number(payeeBal[currency] || 0) + net);
    await c.query('UPDATE wallets SET balances = $1::jsonb WHERE user_id = $2::integer', [JSON.stringify(payerBal), b.payer_id]);
    await c.query('UPDATE wallets SET balances = $1::jsonb WHERE user_id = $2::integer', [JSON.stringify(payeeBal), b.payee_id]);

    const names = await c.query('SELECT id, full_name, email FROM users WHERE id = ANY($1::int[])', [[b.payer_id, b.payee_id]]);
    const payer = names.rows.find((r: any) => Number(r.id) === Number(b.payer_id));
    const payee = names.rows.find((r: any) => Number(r.id) === Number(b.payee_id));
    const reference = `CALL-${Date.now().toString(36).toUpperCase()}-${randomBytes(3).toString('hex').toUpperCase()}`;
    const tx = await c.query(
      `INSERT INTO transactions (reference_code, type_code, status, amount, currency, fee, description, sender_id, receiver_id, sender_wallet_id, receiver_wallet_id, metadata)
       VALUES ($1::text,'TR','Completed',$2::numeric,$3::text,$4::numeric,$5::text,$6::integer,$7::integer,$8::text,$9::text,$10::jsonb) RETURNING id`,
      [reference, net, currency, commission, `Appel OnChat avec ${payee?.full_name || 'un contact'} (${fmtDuration(seconds)})`,
        b.payer_id, b.payee_id, payerW.rows[0].id_wallet, payeeW.rows[0].id_wallet,
        JSON.stringify({ onchat_call: true, call_id: callId, seconds, rate_per_minute: rate, total, commission, net })]
    );
    await c.query(
      `UPDATE call_billing SET status=$2, seconds=$3, total=$4, commission=$5, net=$6, reference=$7, transaction_id=$8, billed_at=NOW() WHERE call_id=$1`,
      [callId, status, seconds, total, commission, net, reference, tx.rows[0].id]
    );
    await c.query('COMMIT');
    after = { b: { ...b, seconds, total, commission, net, currency, reference }, payerName: payer?.full_name || 'Un contact', payeeName: payee?.full_name || 'Un contact', payerEmail: payer?.email, payeeEmail: payee?.email, payerBalance: payerBal[currency] };
  } catch (e) {
    try { await c.query('ROLLBACK'); } catch { /* noop */ }
    console.error('[call-billing] settle', e);
    return null;
  } finally { c.release(); }

  if (after) void notifyBilling(after);
  const row = await db.query('SELECT payer_id FROM call_billing WHERE call_id = $1', [callId]);
  return row.rows[0] ? getCallBilling(callId, Number(row.rows[0].payer_id)) : null;
}

async function notifyBilling(a: { b: any; payerName: string; payeeName: string; payerEmail?: string; payeeEmail?: string; payerBalance: number }) {
  const { b } = a;
  const dur = fmtDuration(b.seconds);
  try {
    await createNotification(Number(b.payer_id), 'Appel facturé',
      `Appel avec ${a.payeeName} · ${dur} · ${fmtMoney(b.total, b.currency)} débités.`, 'general', { callId: b.call_id, contactId: Number(b.payee_id) });
    await createNotification(Number(b.payee_id), 'Paiement reçu',
      `Appel avec ${a.payerName} · ${dur} · ${fmtMoney(b.net, b.currency)} reçus.`, 'general', { callId: b.call_id, contactId: Number(b.payer_id) });
  } catch (e) { console.error('[call-billing] notif', e); }
  const base = process.env.NEXT_PUBLIC_APP_URL || 'https://app.cashpay-all.com';
  try {
    if (a.payerEmail) await sendEmail(a.payerEmail, 'Reçu de votre appel OnChat', 'receipt', {
      title: 'Reçu d\u2019appel OnChat', greeting: `Bonjour ${a.payerName},`,
      message: `Votre appel avec ${a.payeeName} a duré ${dur} au tarif de ${fmtMoney(b.rate_per_minute, b.currency)} par minute. Nouveau solde ${b.currency} : ${a.payerBalance.toFixed(2)}.`,
      amount: fmtMoney(b.net, b.currency), fee: fmtMoney(b.commission, b.currency), total: fmtMoney(b.total, b.currency),
      reference: b.reference, buttonText: 'Voir mes transactions', buttonUrl: `${base}/transactions`, signature: "L'équipe CashPay",
    });
    if (a.payeeEmail) await sendEmail(a.payeeEmail, 'Paiement reçu pour votre appel OnChat', 'receipt', {
      title: 'Paiement reçu', greeting: `Bonjour ${a.payeeName},`,
      message: `Votre appel avec ${a.payerName} a duré ${dur}. Votre part (${(100 - Number(b.network_percent)).toFixed(0)} %) a été créditée sur votre portefeuille ${b.currency}.`,
      amount: fmtMoney(b.net, b.currency), fee: fmtMoney(b.commission, b.currency), total: fmtMoney(b.total, b.currency),
      reference: b.reference, buttonText: 'Voir mes transactions', buttonUrl: `${base}/transactions`, signature: "L'équipe CashPay",
    });
  } catch (e) { console.error('[call-billing] email', e); }
}
