'use client';

import { useState } from 'react';
import { Loader2, Search, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useAlertDialog } from '@/hooks/use-alert-dialog';
import { getAgentCreditEligibility, submitAgentCreditRequest } from '@/lib/actions/agent-loan.actions';

const CURRENCIES = ['USD', 'CDF', 'EUR'];

export default function AgentCreditRequestPage() {
  const { openAlert } = useAlertDialog();
  const [identifier, setIdentifier] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [info, setInfo] = useState<any>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [amount, setAmount] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);

  const check = async (cur = currency) => {
    setBusy(true); setInfo(null); setDuration(null);
    const r: any = await getAgentCreditEligibility(identifier, cur);
    setBusy(false);
    if (!r.success) return openAlert({ title: 'Vérification impossible', description: r.error, variant: 'error' });
    setInfo(r);
    if (r.eligible && r.durations?.length) setDuration(r.durations[0]);
  };

  const num = Number(amount);
  // Plus de caution : plafond selon l'éligibilité du client (transactions), équivalent 50 USD par palier.
  const maxAmount: number | null = info?.unlimited ? null : (info?.maxAmount ?? null);
  const enough = info ? (maxAmount === null || num <= maxAmount + 0.005) : false;
  const canSubmit = !!info?.eligible && !!duration && num > 0 && enough && pin.length === 4 && !busy;

  const submit = async () => {
    if (!duration) return;
    setBusy(true);
    const r = await submitAgentCreditRequest({ identifier, amount: num, currency, durationMonths: duration, pin });
    setBusy(false);
    if (r.success) {
      openAlert({ title: 'Demande enregistrée', description: `La demande de crédit de ${num.toFixed(2)} ${currency} pour ${info.client.full_name} est en attente d’approbation.`, variant: 'success' });
      setInfo(null); setAmount(''); setPin(''); setIdentifier(''); setDuration(null);
    } else {
      openAlert({ title: 'Demande refusée', description: r.error, variant: 'error' });
    }
  };

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Demande de crédit pour un client</h1>
        <p className="text-sm text-muted-foreground">Aucune caution n’est exigée : le client doit avoir réalisé 5 dépôts, 5 retraits et 5 transferts. La demande suit ensuite l’approbation habituelle.</p>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">1. Client et devise</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <Label htmlFor="client-id">ID portefeuille ou téléphone du client</Label>
          <Input id="client-id" value={identifier} onChange={e => { setIdentifier(e.target.value); setInfo(null); }} placeholder="CD0100000001 ou +243…" />
          <Label>Devise du crédit</Label>
          <RadioGroup value={currency} onValueChange={v => { setCurrency(v); setInfo(null); }} className="flex gap-4">
            {CURRENCIES.map(c => (
              <div key={c} className="flex items-center gap-2"><RadioGroupItem value={c} id={`cur-${c}`} /><Label htmlFor={`cur-${c}`}>{c}</Label></div>
            ))}
          </RadioGroup>
          <Button onClick={() => check()} disabled={busy || identifier.trim().length < 6}>
            {busy ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Search className="h-4 w-4 mr-2" />}Vérifier le client
          </Button>
        </CardContent>
      </Card>

      {info && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{info.client.full_name}</CardTitle>
            <CardDescription>{info.client.id_wallet} · {info.client.country} · Solde {currency} : {Number(info.balance).toFixed(2)}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {!info.eligible ? (
              <p className="text-sm text-destructive">{info.reason || 'Client non éligible au crédit.'}</p>
            ) : (
              <>
                <div className="space-y-2">
                  <Label>Durée</Label>
                  <RadioGroup value={duration ? String(duration) : ''} onValueChange={v => setDuration(Number(v))} className="space-y-1">
                    {info.durations.map((d: number) => (
                      <div key={d} className="flex items-center gap-2">
                        <RadioGroupItem value={String(d)} id={`dur-${d}`} />
                        <Label htmlFor={`dur-${d}`}>{d} mois — intérêt {info.interestRates[d]} %</Label>
                      </div>
                    ))}
                  </RadioGroup>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="amount">Montant demandé ({currency})</Label>
                  <Input id="amount" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} />
                  {info?.eligibility && (
                    <p className={`text-xs ${enough ? 'text-muted-foreground' : 'text-destructive'}`}>
                      <ShieldCheck className="inline h-3 w-3 mr-1" />Éligibilité {info.eligibility.percent} % — plafond : {info.unlimited ? 'illimité' : maxAmount !== null ? `${maxAmount.toLocaleString('fr-FR')} ${currency}` : 'indisponible'}
                    </p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="agent-pin">Votre PIN d’agent</Label>
                  <Input id="agent-pin" type="password" inputMode="numeric" maxLength={4} value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} />
                </div>
                <Button className="w-full" onClick={submit} disabled={!canSubmit}>
                  {busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Soumettre la demande
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
