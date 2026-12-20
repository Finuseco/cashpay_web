import { db } from '@/lib/db';
import { countryToCode } from '@/lib/utils';
import { nationalCurrencyOf, isInternationalCurrency } from '@/lib/currency-policy';

/**
 * Éligibilité au crédit LoanMe — sans caution.
 * Un client devient éligible après 5 dépôts + 5 retraits + 5 transferts (15 transactions = 100 %).
 * Chaque nouvelle série de 15 (5/5/5) ouvre un palier :
 *   100 % → plafond équivalent à 50 USD    (50 USD / 50 EUR / équivalent en devise nationale)
 *   200 % → plafond équivalent à 100 USD
 *   300 % → plus de plafond
 * Les plafonds en devise nationale sont TOUJOURS calculés avec les taux de change en base.
 */
export const REQUIRED_PER_KIND = 5;
export const MAX_LEVEL = 3;
export const BASE_LIMIT_USD = 50;
/** Une transaction ne compte que si elle vaut au moins cet équivalent en USD (anti-farming). */
export const MIN_TX_USD = 1;

const DEPOSIT_SELF = ['DP', 'DP_CRYPTO', 'DP_CARD', 'DP_PAYPAL'];

export interface EligibilityProgress {
  deposits: number; withdrawals: number; transfers: number;
  required: number;                // par type
  completedSets: number;           // séries 5/5/5 complètes (0..3)
  percent: number;                 // 0..300
  level: number;                   // 0 = non éligible, 1..3
  eligible: boolean;
  missing: { deposits: number; withdrawals: number; transfers: number };
  nextLevelPercent: number | null; // prochain palier (100/200/300) ou null si max
}

export interface LoanLimit {
  unlimited: boolean;
  maxAmount: number | null;        // null si illimité ou taux indisponible
  rateAvailable: boolean;
}

async function usdRates(country: string | null | undefined): Promise<Record<string, number>> {
  const code = countryToCode(country);
  const out: Record<string, number> = { USD: 1 };
  if (!code) return out;
  const { rows } = await db.query('SELECT from_currency, to_currency, rate FROM exchange_rates WHERE country_code = $1', [code]);
  // valeur d'1 unité de devise X en USD
  for (const r of rows) {
    const rate = Number(r.rate);
    if (!(rate > 0)) continue;
    if (r.to_currency === 'USD') out[r.from_currency] = rate;
  }
  for (const r of rows) {
    const rate = Number(r.rate);
    if (!(rate > 0)) continue;
    if (r.from_currency === 'USD' && out[r.to_currency] === undefined) out[r.to_currency] = 1 / rate;
  }
  return out;
}

export async function getEligibilityProgress(userId: number): Promise<EligibilityProgress> {
  const user = (await db.query('SELECT country FROM users WHERE id=$1', [userId])).rows[0];
  const toUsd = await usdRates(user?.country);
  const { rows } = await db.query(
    `SELECT type_code, amount, currency, receiver_id FROM transactions
      WHERE status = 'Completed' AND (
            (type_code = ANY($2::text[]) AND sender_id = $1)
         OR (type_code = 'DP_AGENT' AND receiver_id = $1)
         OR ((type_code = 'WD' OR type_code LIKE 'WD\\_%') AND sender_id = $1)
         OR (type_code = 'TR' AND sender_id = $1 AND receiver_id IS NOT NULL AND receiver_id <> $1))
      ORDER BY id DESC LIMIT 600`, [userId, DEPOSIT_SELF]);

  let deposits = 0, withdrawals = 0, transfers = 0;
  for (const r of rows) {
    const factor = toUsd[String(r.currency || '').toUpperCase()];
    // Taux inconnu : on accepte (ne pénalise pas le client) ; sinon seuil minimal d'1 USD.
    if (factor !== undefined && Number(r.amount) * factor < MIN_TX_USD) continue;
    const t = String(r.type_code);
    if (t === 'DP_AGENT' || DEPOSIT_SELF.includes(t)) deposits++;
    else if (t === 'TR') transfers++;
    else withdrawals++;
  }

  const R = REQUIRED_PER_KIND;
  const sets = Math.min(MAX_LEVEL, Math.floor(Math.min(deposits, withdrawals, transfers) / R));
  const workingLevel = Math.min(MAX_LEVEL, sets + 1);
  const cap = R * workingLevel;
  const counted = Math.min(deposits, cap) + Math.min(withdrawals, cap) + Math.min(transfers, cap);
  const percent = Math.min(MAX_LEVEL * 100, Math.round((counted / (R * 3)) * 100));
  const level = sets;
  const targetPer = R * workingLevel;
  return {
    deposits, withdrawals, transfers, required: R, completedSets: sets, percent, level,
    eligible: level >= 1,
    missing: {
      deposits: Math.max(0, targetPer - deposits), withdrawals: Math.max(0, targetPer - withdrawals), transfers: Math.max(0, targetPer - transfers),
    },
    nextLevelPercent: level >= MAX_LEVEL ? null : (level + 1) * 100,
  };
}

/** Plafond d'un prêt dans une devise donnée, selon le niveau atteint. */
export async function getLoanLimit(userId: number, currency: string, level: number): Promise<LoanLimit> {
  const cur = String(currency || '').toUpperCase();
  if (level >= MAX_LEVEL) return { unlimited: true, maxAmount: null, rateAvailable: true };
  if (level < 1) return { unlimited: false, maxAmount: 0, rateAvailable: true };
  const usd = BASE_LIMIT_USD * level;
  if (cur === 'USD' || cur === 'EUR') return { unlimited: false, maxAmount: usd, rateAvailable: true };
  const user = (await db.query('SELECT country FROM users WHERE id=$1', [userId])).rows[0];
  const toUsd = await usdRates(user?.country);
  const f = toUsd[cur];
  if (!f || !(f > 0)) return { unlimited: false, maxAmount: null, rateAvailable: false };
  // montant national équivalent à `usd` dollars, arrondi à l'unité inférieure (jamais au-dessus du plafond)
  return { unlimited: false, maxAmount: Math.floor((usd / f) * 100) / 100, rateAvailable: true };
}

/** Plafonds pour toutes les devises permises du pays (USD, EUR, nationale). */
export async function getLoanLimits(userId: number, level: number) {
  const user = (await db.query('SELECT country FROM users WHERE id=$1', [userId])).rows[0];
  const national = nationalCurrencyOf(user?.country);
  const currencies = [...new Set(['USD', 'EUR', ...(national ? [national] : [])])];
  const out: Record<string, LoanLimit> = {};
  for (const c of currencies) out[c] = await getLoanLimit(userId, c, level);
  return { currencies, nationalCurrency: national, limits: out };
}

/** Lève une erreur claire si la demande dépasse le plafond du client. */
export async function assertLoanAllowed(userId: number, currency: string, amount: number) {
  const p = await getEligibilityProgress(userId);
  if (!p.eligible) {
    const parts = [] as string[];
    if (p.missing.deposits) parts.push(`${p.missing.deposits} dépôt(s)`);
    if (p.missing.withdrawals) parts.push(`${p.missing.withdrawals} retrait(s)`);
    if (p.missing.transfers) parts.push(`${p.missing.transfers} transfert(s)`);
    throw new Error(`Vous n’êtes pas encore éligible au crédit (${p.percent} %). Il vous manque ${parts.join(', ')}.`);
  }
  const lim = await getLoanLimit(userId, currency, p.level);
  if (!lim.rateAvailable) throw new Error('Taux de change indisponible pour votre devise nationale. Choisissez USD ou EUR, ou réessayez plus tard.');
  if (!lim.unlimited && lim.maxAmount !== null && amount > lim.maxAmount + 0.005) {
    const next = p.level < MAX_LEVEL ? ` Réalisez une nouvelle série de 5 dépôts, 5 retraits et 5 transferts pour atteindre ${(p.level + 1) * 100} % et augmenter votre plafond.` : '';
    throw new Error(`Montant supérieur à votre plafond actuel : ${lim.maxAmount.toLocaleString('fr-FR')} ${String(currency).toUpperCase()}.${next}`);
  }
  return { progress: p, limit: lim };
}

export { isInternationalCurrency };
