import { db } from '@/lib/db';

export type PromoCategory = 'transfer' | 'withdrawal' | 'deposit';

/** Catégorie de promotion d'un code de frais (TR = transfert, WD* = retrait, DP* = dépôt). */
export function promoCategory(code: string | null | undefined): PromoCategory | null {
  const c = String(code ?? '').trim().toUpperCase();
  if (c === 'TR' || c === 'TRANSFER') return 'transfer';
  if (c === 'WD' || c === 'WITHDRAWAL' || c.startsWith('WD_')) return 'withdrawal';
  if (c === 'DP' || c === 'DEPOSIT' || c.startsWith('DP_')) return 'deposit';
  return null;
}

const CACHE_MS = 15_000;
const cache = new Map<string, { at: number; rate: number | null }>();

/**
 * Taux (%) de la promotion en cours pour cette catégorie, ou null s'il n'y en a pas.
 * L'heure est évaluée par PostgreSQL dans le fuseau de chaque promotion. Lecture sur le pool
 * (jamais sur la connexion d'une transaction en cours) ; en cas d'erreur, aucune promotion.
 */
export async function activePromotionRate(category: PromoCategory): Promise<number | null> {
  const hit = cache.get(category);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.rate;
  let rate: number | null = null;
  try {
    const { rows } = await db.query(
      `SELECT MIN(rate_percent) AS rate FROM fee_promotions
       WHERE active AND $1 = ANY(applies_to) AND (
         (kind='manual' AND (starts_at IS NULL OR starts_at<=NOW()) AND (ends_at IS NULL OR ends_at>NOW()))
         OR (kind='range' AND starts_at<=NOW() AND ends_at>NOW())
         OR (kind='weekly'
             AND EXTRACT(DOW FROM (NOW() AT TIME ZONE timezone))::int = ANY(weekdays)
             AND (NOW() AT TIME ZONE timezone)::time >= start_time
             AND (NOW() AT TIME ZONE timezone)::time <= end_time))`,
      [category],
    );
    rate = rows[0]?.rate === null || rows[0]?.rate === undefined ? null : Number(rows[0].rate);
  } catch {
    rate = null;
  }
  cache.set(category, { at: Date.now(), rate });
  return rate;
}

export function resetPromotionCache() { cache.clear(); }

/** Applique la promotion : le frais ne dépasse jamais `taux % du montant` (une promotion ne fait que baisser). */
export async function applyPromotion(fee: number, amount: number, code: string | null | undefined): Promise<number> {
  if (!Number.isFinite(fee) || fee <= 0 || !Number.isFinite(amount) || amount <= 0) return fee;
  const category = promoCategory(code);
  if (!category) return fee;
  const rate = await activePromotionRate(category);
  if (rate === null) return fee;
  const capped = (amount * rate) / 100;
  return capped < fee ? Number(capped.toFixed(8)) : fee;
}
