'use server';

import { db } from '@/lib/db';
import { getAuthenticatedUser } from './user.actions';
import { getLocalCurrency } from './currency.actions';
import { countryToCode } from '../utils';

export type LocalPricing = { currency: { code: string; symbol: string } | null; rates: Record<string, number> };

/**
 * Devise locale de l'utilisateur connecté (issue de son pays, donc de la session) et taux de conversion
 * depuis chaque devise de vente vers cette devise, lus dans les taux de change en vigueur du pays.
 */
export async function getLocalPricing(): Promise<LocalPricing> {
  const user = await getAuthenticatedUser();
  const local = await getLocalCurrency(user);
  const code = user?.country ? countryToCode(user.country) : null;
  if (!user || !local || !code) return { currency: null, rates: {} };
  try {
    const { rows } = await db.query('SELECT from_currency, to_currency, rate FROM exchange_rates WHERE country_code = $1', [code]);
    const direct = new Map<string, number>();
    for (const r of rows) {
      const v = parseFloat(r.rate);
      if (v > 0) direct.set(`${r.from_currency}>${r.to_currency}`, v);
    }
    const rateOf = (from: string): number | null => {
      if (from === local.code) return 1;
      const d = direct.get(`${from}>${local.code}`);
      if (d) return d;
      const inv = direct.get(`${local.code}>${from}`);
      if (inv) return 1 / inv;
      if (from !== 'USD') {
        const toUsd = direct.get(`${from}>USD`) ?? (direct.get(`USD>${from}`) ? 1 / (direct.get(`USD>${from}`) as number) : null);
        const usdLocal = direct.get(`USD>${local.code}`) ?? (direct.get(`${local.code}>USD`) ? 1 / (direct.get(`${local.code}>USD`) as number) : null);
        if (toUsd && usdLocal) return toUsd * usdLocal;
      }
      return null;
    };
    const rates: Record<string, number> = {};
    for (const from of ['USD', 'EUR']) {
      const r = rateOf(from);
      if (r) rates[from] = r;
    }
    return { currency: { code: local.code, symbol: local.symbol }, rates };
  } catch (e) {
    console.error('[local pricing]', e);
    return { currency: { code: local.code, symbol: local.symbol }, rates: {} };
  }
}
