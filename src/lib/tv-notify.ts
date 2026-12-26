import { db } from '@/lib/db';
import { notifyCustomer, providerName, money, dateFr, originFromRequest } from '@/lib/intl-notify';

/** E-mail / SMS / WhatsApp professionnels après une tentative d'abonnement TV (succès ou échec). */
export async function notifyTvOutcome(opts: {
  userId: number; offerId: number; smartcard: string; currency: string; amount: number;
  ok: boolean; reason?: string; origin?: any;
}) {
  try {
    const o = (await db.query('SELECT provider_code, provider_name, package_name FROM tv_subscription_fees WHERE id=$1', [opts.offerId])).rows[0];
    const code = String(o?.provider_code || o?.provider_name || '');
    const pv = providerName(o?.provider_name || code) || 'Abonnement TV';
    const pack = String(o?.package_name || '');
    const card = String(opts.smartcard || '');
    const amt = money(opts.amount, opts.currency);
    const u = (await db.query('SELECT full_name FROM users WHERE id=$1', [opts.userId])).rows[0];
    const greeting = `Bonjour ${u?.full_name || ''},`.replace(' ,', ',');
    if (opts.ok) {
      await notifyCustomer(opts.userId, {
        subject: `Abonnement ${pv} activé${pack ? ` — ${pack}` : ''}`,
        inApp: `Votre abonnement ${pv}${pack ? ` (${pack})` : ''} pour la carte ${card} a été payé : ${amt}.`,
        sms: `CashPay: abonnement ${pv}${pack ? ' ' + pack : ''} paye (${amt}) pour la carte ${card}.`,
        link: '/dashboard',
        mail: {
          title: 'Votre abonnement est activé', statusLabel: 'Paiement confirmé', tone: 'success', provider: code,
          greeting, intro: `Nous confirmons le paiement de votre abonnement ${pv}. Voici le récapitulatif complet de l’opération.`,
          rows: [['Opérateur', pv], ['Forfait', pack], ['Carte / décodeur', card], ['Montant débité', amt], ['Date', dateFr()], ['Statut', 'Payé']],
          note: 'L’activation est généralement effective en quelques minutes. Si votre décodeur ne reflète pas le renouvellement après un délai raisonnable, redémarrez-le et contactez notre service client avec ce message.',
          origin: opts.origin,
        },
      });
    } else {
      await notifyCustomer(opts.userId, {
        subject: `Abonnement ${pv} non effectué`,
        inApp: `Votre abonnement ${pv}${pack ? ` (${pack})` : ''} n’a pas pu être effectué. Aucun montant n’a été conservé. Vous pouvez réessayer.`,
        sms: `CashPay: votre abonnement ${pv}${pack ? ' ' + pack : ''} n'a pas pu etre effectue. Aucun montant n'a ete conserve. Reessayez.`,
        link: '/dashboard',
        mail: {
          title: 'Votre abonnement n’a pas pu être effectué', statusLabel: 'Opération non aboutie', tone: 'danger', provider: code,
          greeting, intro: `Nous n’avons pas pu finaliser votre abonnement ${pv}. Vous n’avez pas été débité définitivement : tout montant éventuellement retenu est restitué automatiquement.`,
          rows: [['Opérateur', pv], ['Forfait', pack], ['Carte / décodeur', card], ['Montant', amt], ['Date', dateFr()], ['Statut', 'Non effectué']],
          note: 'Vérifiez le numéro de carte ou de décodeur, ainsi que votre solde, puis réessayez. Si le problème persiste, contactez notre service client.',
          origin: opts.origin,
        },
      });
    }
  } catch (e) { console.error('[tv-notify]', e); }
}
