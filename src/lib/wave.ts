import crypto from 'crypto';

/**
 * Client Wave Payout (https://docs.wave.com/payout).
 * Clés, secret de signature et pays/devises pris dans la configuration (admin « Clés et API ») : rien n'est codé ici.
 */
const BASE = 'https://api.wave.com';

export interface WavePayoutInput {
  amount: number | string;       // montant net reçu par le bénéficiaire, entier
  currency: string;              // devise du pays (ISO 4217)
  mobile: string;                // E.164
  name?: string;
  reference?: string;            // client_reference (idempotence côté CashPay)
  reason?: string;               // 40 caractères max
  nationalId?: string;
  idempotencyKey?: string;
}

/** Pays pris en charge, d'après WAVE_COUNTRIES (« SN:XOF,CI:XOF »). */
export function waveCountries(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(process.env.WAVE_COUNTRIES || '').split(',')) {
    const [c, cur] = part.split(':').map(x => (x || '').trim().toUpperCase());
    if (c && cur) out[c] = cur;
  }
  return out;
}
export const waveCurrencyFor = (countryCode: string) => waveCountries()[String(countryCode || '').toUpperCase()] || null;

function headers(body: string, idem?: string): Record<string, string> {
  const key = process.env.WAVE_API_KEY;
  if (!key) throw new Error('Wave n’est pas configuré.');
  const h: Record<string, string> = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' };
  if (idem) h['Idempotency-Key'] = idem;
  const secret = process.env.WAVE_SIGNING_SECRET;
  if (secret) {
    const ts = Math.floor(Date.now() / 1000).toString();
    h['Wave-Signature'] = `t=${ts},v1=${crypto.createHmac('sha256', secret).update(ts + body).digest('hex')}`;
  }
  return h;
}

async function call(method: 'GET' | 'POST', path: string, payload?: unknown, idem?: string) {
  const body = payload === undefined ? '' : JSON.stringify(payload);
  const res = await fetch(BASE + path, { method, headers: headers(body, idem), body: body || undefined, signal: AbortSignal.timeout(25000) });
  const text = await res.text();
  let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { /* vide */ }
  return { ok: res.ok, status: res.status, json };
}

export async function wavePayout(i: WavePayoutInput) {
  const amount = String(Math.round(Number(i.amount)));
  if (!/^[1-9]\d*$/.test(amount)) throw new Error('Montant Wave invalide.');
  if (!/^\+\d{8,15}$/.test(i.mobile)) throw new Error('Numéro de téléphone invalide (format international requis).');
  const body: Record<string, string> = { currency: i.currency.toUpperCase(), receive_amount: amount, mobile: i.mobile };
  if (i.name) body.name = i.name.slice(0, 255);
  if (i.reference) body.client_reference = i.reference.slice(0, 255);
  if (i.reason) body.payment_reason = i.reason.slice(0, 40);
  if (i.nationalId) body.national_id = i.nationalId.slice(0, 255);
  const r = await call('POST', '/v1/payout', body, i.idempotencyKey || crypto.randomUUID());
  const failed = !r.ok || r.json?.code || r.json?.payout_error;
  return { success: !failed, status: r.json?.status as string | undefined, id: r.json?.id as string | undefined, fee: r.json?.fee, error: failed ? (r.json?.payout_error?.message || r.json?.message || r.json?.code || `HTTP ${r.status}`) : undefined, raw: r.json };
}
export const waveGetPayout = (id: string) => call('GET', `/v1/payout/${encodeURIComponent(id)}`);
export const waveSearchByReference = (ref: string) => call('GET', `/v1/payouts/search?client_reference=${encodeURIComponent(ref)}`);
export const waveReverse = (id: string) => call('POST', `/v1/payout/${encodeURIComponent(id)}/reverse`, {}, crypto.randomUUID());
