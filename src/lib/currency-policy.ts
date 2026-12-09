import { countries } from '@/lib/countries';

/**
 * Politique des devises CashPay : chaque pays dispose de 3 devises —
 * deux internationales (USD, EUR) et sa devise nationale (currency_code du pays).
 * Aucune devise nationale n'est codée en dur : elle se déduit du pays du profil.
 */
export const INTERNATIONAL_CURRENCIES = ['USD', 'EUR'] as const;

const normalize = (value: unknown) =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase();

const byKey = new Map<string, (typeof countries)[number]>();
for (const country of countries) {
  byKey.set(normalize(country.code), country);
  byKey.set(normalize(country.name), country);
}

/** Devise nationale (ISO 4217) d'un pays donné par son code ISO ou son nom ; null si inconnu. */
export function nationalCurrencyOf(country: unknown): string | null {
  const row = byKey.get(normalize(country));
  const code = String(row?.currency_code || '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

export function isInternationalCurrency(currency: unknown): boolean {
  return (INTERNATIONAL_CURRENCIES as readonly string[]).includes(
    String(currency ?? '').trim().toUpperCase(),
  );
}

/** USD, EUR et la devise nationale du pays (dédoublonnées). */
export function allowedCurrenciesForCountry(country: unknown): string[] {
  const national = nationalCurrencyOf(country);
  return [...new Set([...INTERNATIONAL_CURRENCIES, ...(national ? [national] : [])])];
}

export function isCurrencyAllowedForCountry(currency: unknown, country: unknown): boolean {
  return allowedCurrenciesForCountry(country).includes(String(currency ?? '').trim().toUpperCase());
}
