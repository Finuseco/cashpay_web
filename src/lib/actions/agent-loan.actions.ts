'use server';

import { db } from '@/lib/db';
import { isAgentRole } from '@/lib/roles';
import { countryIdentity } from '@/lib/super-agent-access';
import { LOAN_INTERNAL_CONTEXT } from '@/lib/loan-internal-context';
import { formatUser } from '@/lib/utils';
import { getAuthenticatedUser } from './user.actions';
import { verifyUserPin } from './auth.actions';
import { createLoanApplication, getLoanOffer } from './loan.actions';

type Frequency = 'weekly' | 'monthly' | 'quarterly';

async function requireActiveAgent() {
  const agent = await getAuthenticatedUser();
  if (!agent || !isAgentRole(agent.role) || String(agent.status).toLowerCase() !== 'active') {
    throw new Error('Un compte Agent actif est requis.');
  }
  if (!agent.country) throw new Error('Pays de l’agent introuvable.');
  return agent;
}

/** Client identifié par ID portefeuille ou téléphone, dans le pays de l'agent uniquement. */
async function findClientForAgent(agent: any, identifier: string) {
  const raw = String(identifier || '').trim();
  if (!raw) throw new Error('ID portefeuille ou téléphone du client requis.');
  const digits = raw.replace(/[^0-9]/g, '');
  const { rows } = await db.query(
    `SELECT * FROM users
     WHERE UPPER(id_wallet) = UPPER($1)
        OR ($2 <> '' AND regexp_replace(COALESCE(phone,''), '[^0-9]', '', 'g') = $2)
     LIMIT 2`,
    [raw, digits],
  );
  if (rows.length !== 1) throw new Error('Client introuvable ou identifiant ambigu.');
  const client = rows[0];
  if (String(client.status).toLowerCase() !== 'active') throw new Error('Le compte du client doit être actif.');
  if (String(client.role) !== 'Client') throw new Error('Seul un compte Client peut recevoir un crédit via un agent.');
  if (!client.country || countryIdentity(client.country) !== countryIdentity(agent.country)) {
    throw new Error('Ce client n’appartient pas à votre pays.');
  }
  return client;
}

async function guaranteeRates(): Promise<Record<number, number>> {
  const { rows } = await db.query('SELECT duration_months, guarantee_rate FROM loan_interest_rates WHERE enabled = TRUE');
  return Object.fromEntries(rows.map((r: any) => [Number(r.duration_months), Number(r.guarantee_rate)]));
}

/**
 * Éligibilité d'un client à un crédit demandé par un agent : les cautions (garantie en
 * pourcentage du montant, par durée) viennent de loan_interest_rates ; la garantie est
 * prélevée sur le solde du client dans la devise du crédit.
 */
export async function getAgentCreditEligibility(identifier: string, currency: string) {
  try {
    const agent = await requireActiveAgent();
    const client = await findClientForAgent(agent, identifier);
    const offer = await getLoanOffer(Number(client.id), currency);
    const rates = await guaranteeRates();
    return {
      success: true as const,
      client: { id: Number(client.id), full_name: client.full_name, id_wallet: client.id_wallet, phone: client.phone, country: client.country },
      eligible: offer.eligible,
      reason: offer.reason,
      currency: offer.currency,
      balance: offer.balance,
      durations: offer.durations,
      interestRates: offer.interestRates || {},
      guaranteeRates: rates,
    };
  } catch (e: any) {
    return { success: false as const, error: e.message || 'Vérification impossible.' };
  }
}

/** Dépose une demande de crédit (statut « pending », approbation habituelle) pour un client. */
export async function submitAgentCreditRequest(args: {
  identifier: string; amount: number; currency: string; durationMonths: number;
  repaymentFrequency?: Frequency; installmentCount?: number; pin: string;
}): Promise<{ success: boolean; error?: string }> {
  try {
    const agent = await requireActiveAgent();
    const pin = await verifyUserPin(Number(agent.id), String(args.pin || ''));
    if (!pin.success) return { success: false, error: pin.error || 'Code PIN incorrect.' };
    const client = await findClientForAgent(agent, args.identifier);

    const currency = String(args.currency || '').toUpperCase();
    const amount = Number(args.amount);
    const durationMonths = Number(args.durationMonths);
    if (!['CDF', 'USD', 'EUR'].includes(currency)) return { success: false, error: 'Devise non autorisée pour LoanMe.' };
    if (!Number.isFinite(amount) || amount <= 0) return { success: false, error: 'Montant invalide.' };
    if (!Number.isInteger(durationMonths) || durationMonths <= 0) return { success: false, error: 'Durée invalide.' };

    // Caution exigée en base : contrôle explicite avant d'appeler le moteur de prêt.
    const rate = (await guaranteeRates())[durationMonths];
    if (rate === undefined) return { success: false, error: 'Aucune caution configurée pour cette durée.' };
    const required = Math.round(amount * rate * 100) / 100;
    const offer = await getLoanOffer(Number(client.id), currency);
    if (!offer.eligible) return { success: false, error: offer.reason || 'Client non éligible.' };
    if (offer.balance + 0.005 < required) {
      return { success: false, error: `Caution insuffisante : le client doit disposer d’au moins ${required.toFixed(2)} ${currency} (${(rate * 100).toFixed(0)} %). Solde actuel : ${offer.balance.toFixed(2)} ${currency}.` };
    }

    const result = await createLoanApplication({
      context: LOAN_INTERNAL_CONTEXT,
      user: formatUser(client),
      amount, currency, interestRate: 0, durationMonths, purpose: `Demande déposée par l’agent ${agent.id_wallet}`,
      repaymentFrequency: args.repaymentFrequency, installmentCount: args.installmentCount,
    });
    if (!result.success) return result;

    try {
      await db.query(
        `UPDATE loans SET requested_by_agent_id = $1
         WHERE id = (SELECT id FROM loans WHERE user_id = $2 AND LOWER(status::text) = 'pending' ORDER BY request_date DESC LIMIT 1)`,
        [Number(agent.id), Number(client.id)],
      );
    } catch (e) {
      console.warn('[agent-credit] requested_by_agent_id non enregistré (migration 20261208 à appliquer).');
    }
    return { success: true };
  } catch (e: any) {
    return { success: false, error: e.message || 'Demande impossible.' };
  }
}
