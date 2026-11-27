'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { calculateTransactionFee } from '@/lib/actions/wallet.actions';
import { MOBILE_MONEY_PAYOUT_MINIMUM } from '@/lib/payments/mobile-money-limits';
import type { Currency, User } from '@/lib/types';
import type { processRdcMobilePayout } from '@/lib/actions/bank.actions';

export function MobileMoneyPayoutForm({ user, currencies, pending, onSubmit }: {
    user: User;
    currencies: Currency[];
    pending: boolean;
    onSubmit: (details: Parameters<typeof processRdcMobilePayout>[0]) => Promise<void>;
}) {
    const availableCurrencies = currencies.filter(item => item.code === 'USD' || item.code === 'CDF');
    const [currency, setCurrency] = useState(availableCurrencies[0]?.code || 'USD');
    const [amount, setAmount] = useState('');
    const [fee, setFee] = useState<number | null>(null);
    const minimum = MOBILE_MONEY_PAYOUT_MINIMUM[currency as keyof typeof MOBILE_MONEY_PAYOUT_MINIMUM];

    useEffect(() => {
        setFee(null);
        if (!Number.isFinite(Number(amount)) || Number(amount) < minimum) return;
        let active = true;
        const timer = setTimeout(() => {
            calculateTransactionFee(Number(amount), currency, 'WD', user.country)
                .then(value => { if (active) setFee(value); })
                .catch(() => { if (active) setFee(null); });
        }, 250);
        return () => {
            active = false;
            clearTimeout(timer);
        };
    }, [amount, currency, minimum, user.country]);

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void onSubmit({
            amount: Number(amount),
            currency,
            recipientPhone: String(data.get('phone')),
            pin: String(data.get('pin')),
        });
    }

    return (
        <Card>
            <CardHeader>
                <CardTitle>Retrait Mobile Money RDC</CardTitle>
                <CardDescription>CashPay identifie l’opérateur à partir du numéro du bénéficiaire.</CardDescription>
            </CardHeader>
            <CardContent>
                <form onSubmit={submit} className="space-y-4">
                    <div className="space-y-2">
                        <Label htmlFor="mobile-money-phone">Numéro du bénéficiaire</Label>
                        <Input id="mobile-money-phone" name="phone" type="tel" required autoComplete="off" placeholder="+243" />
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="mobile-money-currency">Devise</Label>
                        <select id="mobile-money-currency" value={currency} onChange={event => setCurrency(event.target.value)}
                            className="h-10 w-full rounded-md border bg-background px-3">
                            {availableCurrencies.map(item => <option key={item.code} value={item.code}>{item.code}</option>)}
                        </select>
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="mobile-money-amount">Montant</Label>
                        <Input id="mobile-money-amount" type="number" step="any" min={minimum} required
                            value={amount} onChange={event => setAmount(event.target.value)} />
                        <p className="text-sm text-muted-foreground">
                            Minimum {minimum.toLocaleString('fr-FR')} {currency}.
                            {fee !== null && ` Frais CashPay estimés : ${fee.toLocaleString('fr-FR')} ${currency}.`}
                        </p>
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="mobile-money-pin">Code PIN CashPay</Label>
                        <Input id="mobile-money-pin" name="pin" type="password" inputMode="numeric" autoComplete="off"
                            pattern="[0-9]{4}" maxLength={4} required />
                    </div>
                    <Button variant="gradient" className="w-full" disabled={pending || !availableCurrencies.length}>
                        {pending ? 'Envoi en cours…' : 'Demander le retrait'}
                    </Button>
                </form>
            </CardContent>
        </Card>
    );
}
