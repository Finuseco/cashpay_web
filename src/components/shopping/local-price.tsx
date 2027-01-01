'use client';

import { useEffect, useState } from 'react';
import { getLocalPricing, type LocalPricing } from '@/lib/actions/local-pricing';

let cache: { at: number; data: LocalPricing } | null = null;
let inflight: Promise<LocalPricing> | null = null;
const TTL = 5 * 60 * 1000;

function load(): Promise<LocalPricing> {
  if (cache && Date.now() - cache.at < TTL) return Promise.resolve(cache.data);
  if (!inflight) inflight = getLocalPricing().then((d) => { cache = { at: Date.now(), data: d }; return d; }).finally(() => { inflight = null; });
  return inflight;
}

/** Devise locale de l'utilisateur connecté + taux actuels ; rafraîchi toutes les 5 minutes. */
export function useLocalPricing(): LocalPricing | null {
  const [data, setData] = useState<LocalPricing | null>(cache?.data ?? null);
  useEffect(() => {
    let alive = true;
    const run = () => load().then((d) => alive && setData(d)).catch(() => {});
    run();
    const t = setInterval(run, TTL);
    return () => { alive = false; clearInterval(t); };
  }, []);
  return data;
}

export function formatLocal(amount: number, pricing: LocalPricing | null, from = 'USD'): string | null {
  if (!pricing?.currency) return null;
  const rate = from === pricing.currency.code ? 1 : pricing.rates[from];
  if (!rate || !Number.isFinite(amount)) return null;
  return `${Math.round(amount * rate).toLocaleString('fr-FR')} ${pricing.currency.code}`;
}

/** « ≈ 27 500 CDF » : rien n'est affiché si la devise locale ou le taux est indisponible ou identique. */
export function LocalPrice({ amount, from = 'USD', className }: { amount: number; from?: string; className?: string }) {
  const pricing = useLocalPricing();
  if (pricing?.currency?.code === from) return null;
  const text = formatLocal(amount, pricing, from);
  return text ? <span className={className ?? 'text-xs text-muted-foreground'}>≈ {text}</span> : null;
}
