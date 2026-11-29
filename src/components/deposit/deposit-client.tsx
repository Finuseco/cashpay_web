'use client';

import { displayPaymentReference } from '@/lib/payments/public-mobile-money';
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { africanCountries, internationalMethods } from '@/lib/payment-methods';
import { MobileMoneyDepositForm } from './mobile-money-deposit-form';
import { CardDepositForm } from './card-deposit-form';
import { PayPalDepositForm } from './paypal-deposit-form';
import { initiateDeposit, initiateCardDeposit, checkDepositStatus, getDepositAttempts } from '@/lib/actions/deposit.actions';
import { DepositStatusDialog } from './deposit-status-dialog';
import { useToast } from '@/hooks/use-toast';
import type { User } from '@/lib/types';

interface DepositClientProps {
  user: User;
}

export function DepositClient({ user }: DepositClientProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedMethod, setSelectedMethod] = useState<string>('');
  const [isLoading, setIsLoading] = useState(false);
  const [transactionRef, setTransactionRef] = useState<string | null>(null);
  const [status, setStatus] = useState<'pending' | null>(null);
  const [attempts, setAttempts] = useState<Awaited<ReturnType<typeof getDepositAttempts>>>([]);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const result = await getDepositAttempts();
        if (active) setAttempts(result);
      } catch {
        // Le prochain rafraîchissement relira le journal.
      }
    }
    void load();
    const timer = setInterval(load, 5000);
    return () => { active = false; clearInterval(timer); };
  }, []);

  const inFlight = useRef(false);
  const pendingAttempt = useRef<{ key: string; id: string } | null>(null);

  // Filtrage local immédiat sans appel serveur
  const filteredCountries = africanCountries.filter(c =>
    c.name.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const handleFormSubmit = async (data: any) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setIsLoading(true);
    try {
      let result;
      // L'appel backend ne survient qu'ici, lors de la soumission réelle
      if (selectedMethod === 'card') {
        result = await initiateCardDeposit({ ...data, user });
      } else {
        const [countryCode, operator] = selectedMethod.split(':');
        const key = JSON.stringify([selectedMethod, data.amount, data.currency, data.phoneNumber]);
        if (countryCode === 'CD' && pendingAttempt.current?.key !== key) {
          pendingAttempt.current = { key, id: crypto.randomUUID() };
        }
        result = await initiateDeposit({
          ...data,
          user,
          countryCode,
          operator,
          requestId: countryCode === 'CD' ? pendingAttempt.current?.id : undefined,
          paymentMethod: operator
        });
        if (countryCode === 'CD') pendingAttempt.current = null;
      }

      const reference = ('reference' in result && result.reference) || result.transactionId;
      if (result.success && reference) {
        setTransactionRef(reference);
        setStatus('pending');
      } else {
        toast({ title: t('error'), description: result.error || t('errorInternal'), variant: 'destructive' });
      }
    } catch (error: any) {
      toast({ title: t('error'), description: error.message, variant: 'destructive' });
    } finally {
      inFlight.current = false;
      setIsLoading(false);
    }
  };

  const renderSelectedForm = () => {
    if (!selectedMethod) return null;

    if (selectedMethod === 'card') {
      return <CardDepositForm user={user} onSubmit={handleFormSubmit} isSubmitting={isLoading} />;
    }
    if (selectedMethod === 'paypal') {
      return <PayPalDepositForm user={user} onSubmit={handleFormSubmit} isSubmitting={isLoading} />;
    }

    // Extraction des données locales pour le formulaire Mobile Money
    const [countryCode, operator] = selectedMethod.split(':');
    const country = africanCountries.find(c => c.code === countryCode);

    if (!country) return null;

    return (
      <div className="mt-6 pt-6 border-t border-dashed">
        <MobileMoneyDepositForm
          user={user}
          country={country}
          operator={operator}
          onSubmit={handleFormSubmit}
          isSubmitting={isLoading}
        />
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <Card className="border-none shadow-sm">
        <CardHeader>
          <CardTitle>{t('depositTitle', 'Approvisionnement de compte')}</CardTitle>
          <CardDescription>{t('depositDescription', 'Sélectionnez un opérateur pour continuer.')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <Input
            placeholder={t('depositSearchPlaceholder', 'Rechercher un pays...')}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="mb-4"
          />

          <RadioGroup value={selectedMethod} onValueChange={setSelectedMethod} className="space-y-6">
            {filteredCountries.map((country) => (
              <div key={country.code} className="space-y-3">
                <div className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-muted-foreground">
                  <span>{country.flag}</span>
                  <span>{country.name}</span>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  {country.methods.map((method) => {
                    const value = `${country.code}:${method}`;
                    return (
                      <div key={value}>
                        <RadioGroupItem value={value} id={value} className="peer sr-only" />
                        <Label
                          htmlFor={value}
                          className="flex flex-col items-center justify-center rounded-xl border-2 border-muted bg-popover p-4 hover:bg-accent hover:text-accent-foreground peer-data-[state=checked]:border-primary peer-data-[state=checked]:bg-primary/5 cursor-pointer transition-all h-20 text-center"
                        >
                          <span className="text-xs font-bold">{method}</span>
                        </Label>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}

            <div className="space-y-3">
              <div className="text-sm font-bold uppercase tracking-wider text-muted-foreground">
                {internationalMethods.name}
              </div>
              <div className="grid grid-cols-2 gap-3">
                {internationalMethods.methods.map((method) => {
                  const value = method.toLowerCase().replace(/\s/g, '_');
                  return (
                    <div key={value}>
                      <RadioGroupItem value={value} id={value} className="peer sr-only" />
                      <Label
                        htmlFor={value}
                        className="flex flex-col items-center justify-center rounded-xl border-2 border-muted bg-popover p-4 hover:bg-accent hover:text-accent-foreground peer-data-[state=checked]:border-primary peer-data-[state=checked]:bg-primary/5 cursor-pointer transition-all h-20 text-center"
                      >
                        <span className="text-xs font-bold">{method}</span>
                      </Label>
                    </div>
                  );
                })}
              </div>
            </div>
          </RadioGroup>

          {renderSelectedForm()}
        </CardContent>
      </Card>

      {attempts.length > 0 && (
        <Card>
          <CardHeader><CardTitle>Suivi des demandes de dépôt</CardTitle></CardHeader>
          <CardContent>
            <ul className="divide-y">
              {attempts.map(attempt => (
                <li key={displayPaymentReference(attempt.reference)} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <div>
                    <p className="font-medium">{attempt.amount.toLocaleString('fr-FR')} {attempt.currency}</p>
                    <p className="break-all text-sm text-muted-foreground">{displayPaymentReference(attempt.reference)}</p>
                  </div>
                  {attempt.status === 'Pending' ? (
                    <Button variant="outline" onClick={() => { setTransactionRef(attempt.reference); setStatus('pending'); }}>
                      Suivre la confirmation
                    </Button>
                  ) : (
                    <p>{attempt.status === 'Completed' ? 'Dépôt confirmé' : 'Dépôt non abouti'}</p>
                  )}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <DepositStatusDialog
        open={!!status}
        reference={transactionRef}
        instructions={null}
        autoFollow={Boolean(transactionRef?.startsWith('CP-MM-C2B-'))}
        onClose={() => { setStatus(null); setTransactionRef(null); }}
        onSuccess={() => window.location.href = '/transactions'}
        checkStatusAction={async (ref) => {
            const res = await checkDepositStatus(ref);
            return { success: res.success, status: res.status, message: res.message || '' };
        }}
      />
    </div>
  );
}
