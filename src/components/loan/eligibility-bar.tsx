'use client';

import { useEffect, useState } from 'react';

type Limit = { unlimited: boolean; maxAmount: number | null; rateAvailable: boolean };
type Data = {
  progress: {
    deposits: number; withdrawals: number; transfers: number; required: number; percent: number; level: number;
    eligible: boolean; nextLevelPercent: number | null;
    missing: { deposits: number; withdrawals: number; transfers: number };
  };
  limits: Record<string, Limit>;
};

/** Couleur de la barre : violet < 100 %, orange à partir de 100 %, orange foncé à 200 %, vert à 300 %. */
export function eligibilityColor(percent: number) {
  if (percent >= 300) return '#16A34A';
  if (percent >= 200) return '#EA580C';
  if (percent >= 100) return '#F59E0B';
  return '#7A22D4';
}

export function EligibilityBar({ onData }: { onData?: (d: Data) => void }) {
  const [data, setData] = useState<Data | null>(null);

  useEffect(() => {
    let alive = true;
    fetch('/api/v1/loans/eligibility', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(j => { if (alive && j?.success) { setData(j); onData?.(j); } })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  if (!data) return null;
  const p = data.progress;
  const width = Math.min(100, (p.percent / 300) * 100);
  const color = eligibilityColor(p.percent);
  return (
    <div className="rounded-2xl border border-white/15 bg-[#071a4a] p-4 space-y-3">
      <div className="flex items-baseline justify-between">
        <span className="text-[10px] font-black uppercase tracking-widest text-zinc-200">Éligibilité au crédit</span>
        <span className="text-2xl font-black" style={{ color }}>{p.percent}%</span>
      </div>
      <div className="relative h-3 w-full rounded-full bg-white/10 overflow-hidden">
        <div className="h-full rounded-full transition-all" style={{ width: `${width}%`, background: color }} />
        {[100 / 3, 200 / 3].map(x => (
          <span key={x} className="absolute top-0 h-full w-px bg-white/40" style={{ left: `${x}%` }} />
        ))}
      </div>
      <div className="flex justify-between text-[9px] font-bold text-zinc-400"><span>0%</span><span>100%</span><span>200%</span><span>300%</span></div>
      <div className="grid grid-cols-3 gap-2 text-center text-[11px] text-zinc-200">
        <div>Dépôts<br /><b>{p.deposits}</b></div>
        <div>Retraits<br /><b>{p.withdrawals}</b></div>
        <div>Transferts<br /><b>{p.transfers}</b></div>
      </div>
      <p className="text-[11px] text-zinc-300">
        {p.level >= 3
          ? 'Niveau maximum : aucun plafond sur le montant du crédit.'
          : p.eligible
            ? `Vous êtes éligible. Réalisez encore ${p.missing.deposits} dépôt(s), ${p.missing.withdrawals} retrait(s) et ${p.missing.transfers} transfert(s) pour atteindre ${p.nextLevelPercent} % et doubler votre plafond.`
            : `Il vous manque ${p.missing.deposits} dépôt(s), ${p.missing.withdrawals} retrait(s) et ${p.missing.transfers} transfert(s) pour devenir éligible. Aucune caution n’est exigée.`}
      </p>
      {p.eligible && (
        <div className="flex flex-wrap gap-2 text-[11px] text-zinc-200">
          {Object.entries(data.limits).map(([cur, l]) => (
            <span key={cur} className="rounded-full bg-white/10 px-2 py-1">
              {cur} : {l.unlimited ? 'illimité' : l.maxAmount != null ? l.maxAmount.toLocaleString('fr-FR') : '—'}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
