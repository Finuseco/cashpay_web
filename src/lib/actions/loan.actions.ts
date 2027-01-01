'use server';
import { assertLoanAllowed, getEligibilityProgress, getLoanLimits } from '@/lib/loan-eligibility';
import { isAgentRole } from '@/lib/roles';
import {requireSuperAgent,assertManagedUser,countryIdentity} from '@/lib/super-agent-access';
import {readLoanPayment} from '@/lib/loan-payment-intent';
import {LOAN_INTERNAL_CONTEXT} from '@/lib/loan-internal-context';
import {loanPlan} from '@/lib/loan-plan';

import type { User, Loan } from '@/lib/types';
import { sendSms } from '@/services/sms';
import { sendEmail } from '@/services/email';
import { sendWhatsAppTextMessage } from '@/services/whatsapp';
import { createNotification } from './notification.actions';
import { db } from '@/lib/db';
import { handleDbError } from './helpers';
import { format, addMonths, addDays } from 'date-fns';
import { fr } from 'date-fns/locale';
import { createTransaction } from './transaction.actions';
import { calculateTransactionFee } from './wallet.actions';
import { getAuthenticatedUser } from './user.actions';
import { verifyUserPin } from './auth.actions';
import { formatUser, generateReferenceCode } from '../utils';
import type { PoolClient } from 'pg';

export type LoanRepaymentFrequency = 'weekly' | 'monthly' | 'quarterly';

export interface LoanRepayment {
    id: number;
    amount: number;
    type: 'repayment' | 'penalty';
    payment_date: string;
    installment_number?: number;
    installment_numbers?: number[];
    allocations?: Array<{ installment_number: number; amount: number; remaining_amount: number }>;
    installment_remaining?: number;
    debt_remaining?: number;
}

export interface LoanInstallment {
    id: number;
    installment_number: number;
    due_date: string;
    amount: number;
    penalty: number;
    paid_amount: number;
    remaining_amount: number;
    status: 'pending' | 'partial' | 'overdue' | 'paid';
}

export interface LoanHistory extends Loan {
    principal_amount?: number;
    total_repayment?: number;
    status: 'pending' | 'approved' | 'rejected' | 'repaid' | 'defaulted';
    repayments: LoanRepayment[];
    schedule?: LoanInstallment[];
    monthly_payment?: number;
    repayment_frequency?: LoanRepaymentFrequency;
    installment_count?: number;
    installment_amount?: number;
}

interface CreateLoanArgs {
    context?:symbol;
    acceptedTerms?:{totalRepayment:number;interestRate:number;repaymentFrequency:string;installmentCount:number;currency:string;durationMonths:number};
    user: User;
    amount: number;
    currency: string;
    interestRate: number;
    durationMonths: number;
    purpose: string;
    repaymentFrequency?: LoanRepaymentFrequency;
    installmentCount?: number;
}

async function authorizeLoanMutation(userId:number,context?:symbol){
 if(context===LOAN_INTERNAL_CONTEXT)return;
 const current=await getAuthenticatedUser();if(!current||Number(current.id)!==Number(userId))throw new Error('Authentification du titulaire du prêt requise.');
}

async function repaymentReplay(c:PoolClient,userId:number,loanId:number,installmentId:number|null,accepted?:{amount:number;currency:string;fee:number;quoteToken?:string}){
 if(!accepted)return {intent:null,receipt:null};
 const intent=readLoanPayment(String(accepted.quoteToken||''));
 if(intent.userId!==Number(userId)||intent.loanId!==Number(loanId)||intent.installmentId!==installmentId||intent.amount!==accepted.amount||intent.currency!==accepted.currency||intent.fee!==accepted.fee)throw new Error('Ce devis ne correspond pas au remboursement.');
 await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',['loan-payment:'+intent.id]);
 const row=(await c.query("SELECT amount,currency,fee,reference_code,metadata FROM transactions WHERE sender_id=$1 AND type_code='LR' AND status='Completed' AND metadata->>'loanPaymentId'=$2 LIMIT 1",[userId,intent.id])).rows[0];
 if(row){const current=(await c.query('SELECT remaining_balance FROM loans WHERE id=$1 AND user_id=$2',[loanId,userId])).rows[0];return {intent,receipt:{success:true,paid:Number(row.amount),currency:row.currency,fee:Number(row.fee),reference:row.reference_code,remaining:Number(current?.remaining_balance??row.metadata?.remainingAfter),installmentNumber:row.metadata?.installment_number}};}
 if(intent.exp<Date.now())throw new Error('Devis expiré. Vérifiez votre historique avant une nouvelle opération.');
 return {intent,receipt:null};
}

const money = (v: any) => Math.max(0, Number.parseFloat(String(v ?? 0)) || 0);
const roundMoney = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

async function ensureLoanInterestRates(connection: any) {
  await connection.query(`CREATE TABLE IF NOT EXISTS loan_interest_rates (
    duration_months INTEGER PRIMARY KEY,
    interest_rate NUMERIC(8,4) NOT NULL CHECK (interest_rate >= 0),
    guarantee_rate NUMERIC(8,4) NOT NULL DEFAULT 0.20 CHECK (guarantee_rate >= 0),
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await connection.query(`INSERT INTO loan_interest_rates(duration_months,interest_rate,guarantee_rate)
    VALUES (1,24.00,0.20),(3,21.00,0.20),(6,21.00,0.20),(12,21.00,0.20),(24,21.00,0.20)
    ON CONFLICT (duration_months) DO NOTHING`);
}
export async function getLoanInterestRates(): Promise<Record<number,number>> {
  try {
    await ensureLoanInterestRates(db);
    const {rows}=await db.query(`SELECT duration_months,interest_rate FROM loan_interest_rates WHERE enabled=TRUE`);
    return Object.fromEntries(rows.map((r:any)=>[Number(r.duration_months),Number(r.interest_rate)]));
  } catch { return {1:24,3:21,6:21,12:21,24:21}; }
}
async function getConfiguredLoanInterestRate(connection:any,durationMonths:number) {
  const {rows}=await connection.query(`SELECT interest_rate FROM loan_interest_rates WHERE duration_months=$1 AND enabled=TRUE LIMIT 1`,[durationMonths]);
  if(!rows.length) throw new Error(`Aucun taux d’intérêt LoanMe configuré pour ${durationMonths} mois.`);
  return Number(rows[0].interest_rate);
}

/** Taux de garantie (caution) exigé en base pour une durée ; 20 % par défaut si absent. */
async function loanGuaranteeRate(connection:any,durationMonths:number):Promise<number>{
  const {rows}=await connection.query(`SELECT guarantee_rate FROM loan_interest_rates WHERE duration_months=$1 AND enabled=TRUE LIMIT 1`,[durationMonths]);
  const rate=Number(rows[0]?.guarantee_rate);
  return Number.isFinite(rate)&&rate>=0?rate:0.20;
}

function resolveRepaymentPlan(durationMonths:number,frequency?:LoanRepaymentFrequency,installmentCount?:number){
  if(durationMonths===1){
    const count=installmentCount==null?4:Math.trunc(installmentCount);
    if(frequency&&frequency!=='weekly') throw new Error('Un prêt de 1 mois doit être remboursé chaque semaine.');
    if(count<4||count>5) throw new Error('Pour un prêt d’un mois, le nombre d’échéances hebdomadaires doit être de 4 ou 5.');
    return {frequency:'weekly' as const,count};
  }
  const selected=frequency||(durationMonths===3?'monthly':'quarterly');
  const expected=selected==='weekly'?Math.round(durationMonths*4.345):selected==='monthly'?durationMonths:Math.max(1,Math.round(durationMonths/3));
  const count=Math.trunc(installmentCount??expected);
  if(count!==expected) throw new Error(`La fréquence ${selected} pour un prêt de ${durationMonths} mois doit comporter ${expected} échéances.`);
  return {frequency:selected,count};
}

async function createLoanInstallmentSchedule(connection: PoolClient, loanId: number, approvalDate: Date, totalRepayment: number, frequency: LoanRepaymentFrequency, count: number) {
    // Le schéma de production fournit déjà loan_installments. Cette fonction ne fait
    // que générer les échéances; aucune création/modification de table pendant le flux financier.
    const installmentAmount = roundMoney(totalRepayment / count);
    await connection.query(`DELETE FROM loan_installments WHERE loan_id = $1`, [loanId]);
    let allocated = 0;
    for (let n = 1; n <= count; n++) {
        const amount = n === count ? roundMoney(totalRepayment - allocated) : installmentAmount;
        allocated = roundMoney(allocated + amount);
        const dueDate = frequency === 'weekly' ? addDays(approvalDate, n * 7) : addMonths(approvalDate, frequency === 'quarterly' ? n * 3 : n);
        await connection.query(`
            INSERT INTO loan_installments
              (loan_id, installment_number, due_date, amount, penalty_amount, paid_amount, status)
            VALUES ($1,$2,$3,$4,0,0,'pending')
        `, [loanId, n, dueDate, amount]);
    }
    return installmentAmount;
}

async function ensureLoanInstallments(connection: PoolClient, loan: any) {
 const result=await connection.query('SELECT COUNT(*)::int AS count FROM loan_installments WHERE loan_id=$1',[loan.id]);
 if(!Number(result.rows[0]?.count))throw new Error('Échéancier manquant : faites vérifier ce prêt par le support avant tout prélèvement.');
}

async function notifyLoanUser(user: any, subject: string, message: string, data: Record<string, any> = {}) {
    const tasks: Promise<any>[] = [];
    if (user?.phone) {
        tasks.push(sendSms(String(user.phone), message));
        tasks.push(sendWhatsAppTextMessage(String(user.phone), message));
    }
    if (user?.email) {
        tasks.push(sendEmail(String(user.email), subject, 'general', {
            title: subject,
            greeting: `Bonjour ${user.first_name || user.full_name || 'Client'},`,
            message: message.replace(/\n/g, '<br/>'),
            buttonText: 'Voir mes prêts',
            buttonUrl: `${process.env.NEXT_PUBLIC_APP_URL}/loan/history`,
            signature: "L'équipe CashPay"
        }));
    }
    if (user?.id) {
        tasks.push(createNotification(Number(user.id), subject, message, 'new_message', data));
    }
    await Promise.allSettled(tasks);
}

export async function getLoanOffer(userId: number, currency: string): Promise<{
    eligible: boolean;
    reason?: string;
    currency: string;
    balance: number;
    guaranteeRate: number;
    interestRate?: number;
    interestRates?: Record<number,number>;
    durations: number[];
    eligibility?: Awaited<ReturnType<typeof getEligibilityProgress>>;
    maxAmount?: number | null;
    unlimited?: boolean;
}> {
    try {
        const normalizedCurrency = String(currency || '').toUpperCase();
        const { rows: userRows } = await db.query(`
            SELECT u.*, w.balances
            FROM users u LEFT JOIN wallets w ON w.user_id=u.id
            WHERE u.id=$1 LIMIT 1
        `, [userId]);
        if (!userRows.length) return { eligible: false, reason: 'Client introuvable.', currency: normalizedCurrency, balance: 0, guaranteeRate: 0.20, durations: [] };

        const user = userRows[0];
        const balances = typeof user.balances === 'string' ? JSON.parse(user.balances) : (user.balances || {});
        const balance = money(balances[normalizedCurrency]);
        const { rows: activeRows } = await db.query(`
            SELECT id,status FROM loans
            WHERE user_id=$1 AND LOWER(status::text) IN ('pending','approved','defaulted','overdue')
            ORDER BY request_date DESC LIMIT 1
        `, [userId]);
        if (activeRows.length) {
            return { eligible: false, reason: activeRows[0].status === 'pending'
                ? `Vous avez déjà une demande de prêt #${activeRows[0].id} en cours.`
                : `Vous avez déjà un prêt actif #${activeRows[0].id}.`, currency: normalizedCurrency, balance, guaranteeRate: 0.20, durations: [] };
        }

        await ensureLoanInterestRates(db);
        const rates=(await db.query('SELECT duration_months,interest_rate FROM loan_interest_rates WHERE enabled=TRUE')).rows;
        const configuredRates=Object.fromEntries(rates.map(row=>[Number(row.duration_months),Number(row.interest_rate)]));
        const repaidCount = Number((await db.query(`SELECT COUNT(*)::int AS count FROM loans WHERE user_id=$1 AND status='repaid'`, [userId])).rows[0]?.count || 0);
        const configured = String(process.env.LOAN_DURATION_OPTIONS || '').split(',').map(x => Math.trunc(Number(x))).filter(x => [1,3,6,12,24].includes(x));
        const defaults = repaidCount <= 0 ? [1] : repaidCount === 1 ? [1,3] : repaidCount === 2 ? [1,3,6] : repaidCount === 3 ? [1,3,6,12] : [1,3,6,12,24];
        const durations = [...new Set((configured.length ? configured : defaults).filter(x => x >= 1 && Number.isFinite(configuredRates[x])))].sort((a,b)=>a-b);
        if(!durations.length)return {eligible:false,reason:'Aucune durée configurée.',currency:normalizedCurrency,balance,guaranteeRate:0.20,durations:[]};
        // Sans caution : l'éligibilité vient des transactions (5 dépôts, 5 retraits, 5 transferts).
        const eligibility = await getEligibilityProgress(userId);
        const allLimits = await getLoanLimits(userId, eligibility.level);
        const lim = allLimits.limits[normalizedCurrency];
        if (!eligibility.eligible) {
            const parts: string[] = [];
            if (eligibility.missing.deposits) parts.push(`${eligibility.missing.deposits} dépôt(s)`);
            if (eligibility.missing.withdrawals) parts.push(`${eligibility.missing.withdrawals} retrait(s)`);
            if (eligibility.missing.transfers) parts.push(`${eligibility.missing.transfers} transfert(s)`);
            return { eligible: false, reason: `Éligibilité ${eligibility.percent} % : il vous manque ${parts.join(', ')}.`, currency: normalizedCurrency, balance, guaranteeRate: 0, durations, eligibility };
        }
        return { eligible: true, currency: normalizedCurrency, balance, guaranteeRate: 0, interestRate:configuredRates[durations[0]], interestRates:configuredRates, durations, eligibility, maxAmount: lim?.maxAmount ?? null, unlimited: Boolean(lim?.unlimited) };
    } catch (error) {
        await handleDbError(error, 'checking loan eligibility');
        return { eligible: false, reason: 'Service LoanMe indisponible.', currency: String(currency || '').toUpperCase(), balance: 0, guaranteeRate: 0.20, durations: [] };
    }
}

export async function createLoanApplication(args: CreateLoanArgs): Promise<{ success: boolean; error?: string }> {
    const { user, amount, currency, interestRate, durationMonths, purpose } = args;
    await authorizeLoanMutation(user.id,args.context);
    await getLoanQuote(user.id,currency,amount,durationMonths,args.context);
    const connection = await db.getConnection();
    try {
        const plan = resolveRepaymentPlan(durationMonths, args.repaymentFrequency, args.installmentCount);
        const normalizedCurrency = String(currency || '').toUpperCase();
        const requestedAmount = roundMoney(amount);
        if (requestedAmount <= 0) throw new Error('Montant de prêt invalide.');

        await connection.query('BEGIN');
        const configuredInterestRate = await getConfiguredLoanInterestRate(connection, durationMonths);
        await connection.query('SELECT user_id FROM wallets WHERE user_id=$1 FOR UPDATE',[user.id]);
        const canonicalTerms=loanPlan(amount,durationMonths,configuredInterestRate,plan.frequency,plan.count);
        if(args.acceptedTerms&&(args.acceptedTerms.currency!==normalizedCurrency||args.acceptedTerms.durationMonths!==durationMonths||args.acceptedTerms.repaymentFrequency!==plan.frequency||args.acceptedTerms.installmentCount!==plan.count||args.acceptedTerms.interestRate!==configuredInterestRate||!Number.isFinite(args.acceptedTerms.totalRepayment)||Math.abs(args.acceptedTerms.totalRepayment-canonicalTerms.totalRepayment)>0.005))throw new Error('Conditions modifiées. Vérifiez et acceptez le nouveau devis.');
        const { rows: activeRows } = await connection.query(`
            SELECT id,status FROM loans
            WHERE user_id=$1 AND LOWER(status::text) IN ('pending','approved','defaulted','overdue')
            ORDER BY request_date DESC LIMIT 1 FOR UPDATE
        `, [user.id]);
        if (activeRows.length) {
            throw new Error(activeRows[0].status === 'pending'
                ? `Vous avez déjà une demande de prêt #${activeRows[0].id} en cours.`
                : `Vous avez déjà un prêt actif #${activeRows[0].id}.`);
        }

        const { rows: walletRows } = await connection.query('SELECT balances FROM wallets WHERE user_id=$1::integer FOR UPDATE', [user.id]);
        if (!walletRows.length) throw new Error('Portefeuille de l’utilisateur introuvable.');
        // Plus de caution : l'éligibilité dépend des transactions réalisées (5 dépôts, 5 retraits, 5 transferts).
        await assertLoanAllowed(user.id, normalizedCurrency, requestedAmount);
        const totalRepayment = roundMoney(requestedAmount * (1 + configuredInterestRate / 100));
        const installmentAmount = roundMoney(totalRepayment / plan.count);
        await connection.query(`
          INSERT INTO loans
            (user_id, wallet_id, amount, currency, interest_rate, duration, status,
             monthly_payment, remaining_balance, request_date, repayment_frequency,
             installment_count, installment_amount)
          VALUES ($1,$2,$3,$4,$5,$6,'pending',$7,$8,$9,$10,$11,$12)
        `, [user.id, user.id_wallet, requestedAmount, normalizedCurrency, configuredInterestRate, durationMonths,
            installmentAmount, totalRepayment, new Date(), plan.frequency, plan.count, installmentAmount]);
        await connection.query('COMMIT');

        const msg = `CashPay: votre demande de prêt de ${requestedAmount.toFixed(2)} ${normalizedCurrency} a été enregistrée. Aucune caution n'est exigée.`;
        void notifyLoanUser(user, 'Demande LoanMe enregistrée', msg, { type:'loan_application', amount:requestedAmount, currency:normalizedCurrency });
        return { success: true };
    } catch (error) {
        await connection.query('ROLLBACK');
        const dbError = await handleDbError(error, 'creating loan application');
        return { success: false, error: dbError.error || (error as Error).message };
    } finally { connection.release(); }
}

export async function getLoanForUser(userId: number): Promise<Loan | null> {
    try {
        const { rows } = await db.query(`
            SELECT id, amount, remaining_balance, currency, interest_rate, duration, status,
                   monthly_payment, repayment_frequency, installment_count, installment_amount,
                   approval_date AS start_date,
                   CASE WHEN repayment_frequency='weekly'
                        THEN approval_date + (installment_count * interval '7 days')
                        ELSE approval_date + (CASE WHEN repayment_frequency='quarterly' THEN installment_count * 3 ELSE duration END * interval '1 month') END AS end_date
            FROM loans WHERE user_id=$1 AND LOWER(status::text) IN ('approved','defaulted','overdue')
            ORDER BY request_date DESC LIMIT 1`, [userId]);
        if (!rows.length) return null;
        const loan = rows[0];
        const totalAmount = money(loan.amount) * (1 + money(loan.interest_rate) / 100);
        return {
            id: loan.id, amount: totalAmount, principal_amount:money(loan.amount),total_repayment:totalAmount,status:loan.status,
            repaid_amount: totalAmount - money(loan.remaining_balance), currency: loan.currency,
            interest_rate: loan.interest_rate,
            start_date: format(new Date(loan.start_date), 'yyyy-MM-dd'),
            end_date: format(new Date(loan.end_date), 'yyyy-MM-dd'),
            remaining_balance: money(loan.remaining_balance), monthly_payment: money(loan.installment_amount || loan.monthly_payment),
            repayment_frequency: loan.repayment_frequency, installment_count: loan.installment_count,
            installment_amount: money(loan.installment_amount || loan.monthly_payment)
        } as any;
    } catch (error) { await handleDbError(error, 'fetching user loan'); throw new Error('Impossible de charger le crédit actuel. Réessayez.'); }
}

/** Execute all due installments. Safe to call from cron and from the LoanMe USSD entry. */
/** Jours d'attente après l'échéance avant le prélèvement automatique (0 = dès le jour d'échéance). */
const AUTO_REPAYMENT_GRACE_DAYS = (() => { const n = Math.trunc(Number(process.env.LOAN_AUTO_REPAYMENT_GRACE_DAYS ?? 0)); return Number.isFinite(n) && n >= 0 && n <= 60 ? n : 0; })();
/** Les pénalités ne démarrent qu'après ce délai de grâce (inchangé : 7 jours). */
const PENALTY_GRACE_DAYS = 7;

export async function processLoanRepayments(userId?: number,context?:symbol) {
    if(context!==LOAN_INTERNAL_CONTEXT){const current=await getAuthenticatedUser();if(!current)throw new Error('Authentification requise.');if(userId!==undefined&&Number(userId)!==Number(current.id))throw new Error('Accès refusé.');userId=current.id;}
    if(userId===undefined){
      const {rows}=await db.query(`SELECT DISTINCT l.user_id FROM loans l WHERE LOWER(l.status::text) IN ('approved','defaulted','overdue') AND
       (EXISTS(SELECT 1 FROM loan_installments i WHERE i.loan_id=l.id AND i.due_date::date<=CURRENT_DATE-${AUTO_REPAYMENT_GRACE_DAYS} AND COALESCE(i.amount,0)+COALESCE(i.penalty_amount,0)-COALESCE(i.paid_amount,0)>0)
        OR (l.remaining_balance>0 AND NOT EXISTS(SELECT 1 FROM loan_installments existing WHERE existing.loan_id=l.id))) ORDER BY l.user_id`);
      let processed=0,failed=0;const successfulUserIds:number[]=[],errors:Array<{userId:number;error:string}>=[],debitedByCurrency:Record<string,number>={};
      for(const row of rows){try{const result:any=await processLoanRepayments(Number(row.user_id),LOAN_INTERNAL_CONTEXT);if(result.error||result.failed){failed++;errors.push({userId:Number(row.user_id),error:result.error||'Prélèvement refusé.'});}else successfulUserIds.push(Number(row.user_id));processed+=Number(result.processed||0);for(const [currency,amount] of Object.entries(result.debitedByCurrency||{}))debitedByCurrency[currency]=roundMoney((debitedByCurrency[currency]||0)+Number(amount));}catch(e:any){failed++;errors.push({userId:Number(row.user_id),error:e.message||'Recouvrement impossible.'});}}
      return {success:failed===0,processed,failed,successfulUserIds,errors,debitedByCurrency,debited:Object.keys(debitedByCurrency).length===1?Object.values(debitedByCurrency)[0]:0};
    }
    const connection = await db.getConnection();
    const events: Array<{user:any;subject:string;message:string;data:any}> = [];
    let processed = 0;
    let debited = 0;
    let failed = 0;
    try {
        await connection.query('BEGIN');
        const { rows: approvedLoans } = await connection.query(`
          SELECT l.*, u.id AS u_id, u.full_name, u.phone, u.email, u.first_name, u.country, u.id_wallet, u.notifications_channel
          FROM loans l JOIN users u ON u.id=l.user_id
          WHERE LOWER(l.status::text) IN ('approved','defaulted','overdue')
            AND ($1::integer IS NULL OR l.user_id=$1)
            AND (
              l.remaining_balance > 0
              OR EXISTS (
                SELECT 1
                FROM loan_installments li
                WHERE li.loan_id = l.id
                  AND li.due_date::date <= CURRENT_DATE - ${AUTO_REPAYMENT_GRACE_DAYS}
                  AND (
                    COALESCE(li.amount, 0)
                    + COALESCE(li.penalty_amount, 0)
                    - COALESCE(li.paid_amount, 0)
                  ) > 0
              )
            )
          ORDER BY l.id FOR UPDATE OF l
        `, [userId ?? null]);

        for (const loanData of approvedLoans) {
            await ensureLoanInstallments(connection, loanData);
            const scheduleDebt=(await connection.query(`SELECT COALESCE(SUM(GREATEST(0,COALESCE(amount,0)+COALESCE(penalty_amount,0)-COALESCE(paid_amount,0))),0)::text AS debt FROM loan_installments WHERE loan_id=$1`,[loanData.id])).rows[0]?.debt;
            if(Math.abs(Number(scheduleDebt)-Number(loanData.remaining_balance))>0.005)throw new Error('Dette et échéancier incohérents : rapprochement des paiements requis avant prélèvement.');
            const { rows: due } = await connection.query(`
              SELECT * FROM loan_installments
              WHERE loan_id=$1 AND due_date::date <= CURRENT_DATE - ${AUTO_REPAYMENT_GRACE_DAYS} AND COALESCE(amount,0)+COALESCE(penalty_amount,0)-COALESCE(paid_amount,0)>0
              ORDER BY due_date,installment_number FOR UPDATE
            `, [loanData.id]);
            const user = formatUser({...loanData,id:loanData.u_id});
            const currency = String(loanData.currency).toUpperCase();

            for (const inst of due) {
                // Eligible from due date + seven calendar days, including debts past the loan end date.
                const outstandingBeforePenalty=roundMoney(money(inst.amount)+money(inst.penalty_amount)-money(inst.paid_amount));
                const interval=Math.max(1,Math.floor(Number(process.env.LOAN_PENALTY_INTERVAL_DAYS||7))||7);
                const eligible=(await connection.query(`SELECT due_date::date<=CURRENT_DATE-${PENALTY_GRACE_DAYS} AND (COALESCE(last_penalty_date,penalty_applied_on) IS NULL OR COALESCE(last_penalty_date,penalty_applied_on)<=CURRENT_DATE-$2::integer) AS eligible FROM loan_installments WHERE id=$1`,[inst.id,interval])).rows[0]?.eligible;
                if(outstandingBeforePenalty>0.005&&eligible){
                  const penalty=money(await calculateTransactionFee(outstandingBeforePenalty, currency, 'PENALTY', user.country, connection, user.id));
                  if(penalty>0){
                    await connection.query(`UPDATE loan_installments SET penalty_amount=COALESCE(penalty_amount,0)+$1,status='overdue',penalty_applied_on=COALESCE(penalty_applied_on,CURRENT_DATE),last_penalty_date=CURRENT_DATE,updated_at=NOW() WHERE id=$2`,[penalty,inst.id]);
                    await connection.query('UPDATE loans SET remaining_balance=remaining_balance+$1 WHERE id=$2',[penalty,loanData.id]);
                    await connection.query("INSERT INTO loan_repayments(loan_id,amount,type) VALUES($1,$2,'penalty')",[loanData.id,penalty]);
                    inst.penalty_amount=roundMoney(money(inst.penalty_amount)+penalty);
                    events.push({user,subject:'Pénalité LoanMe',message:`CashPay : pénalité de ${penalty.toFixed(2)} ${currency} sur l’échéance ${inst.installment_number}, due le ${format(new Date(inst.due_date),'EEEE dd MMMM yyyy',{locale:fr})}.`,data:{loan_id:loanData.id,installment_id:Number(inst.id),type:'loan_penalty',amount:penalty}});
                  }
                }
                const baseOutstanding = roundMoney(money(inst.amount) + money(inst.penalty_amount) - money(inst.paid_amount));
                if (baseOutstanding <= 0) {
                    await connection.query(`UPDATE loan_installments SET status='paid', updated_at=NOW() WHERE id=$1`, [inst.id]);
                    continue;
                }

                const currentBalanceRows = await connection.query('SELECT balances FROM wallets WHERE user_id=$1::integer FOR UPDATE', [user.id]);
                const balances = typeof currentBalanceRows.rows[0]?.balances === 'string' ? JSON.parse(currentBalanceRows.rows[0].balances) : (currentBalanceRows.rows[0]?.balances || {});
                let available = Number(balances[currency] ?? 0);
                available = Number.isFinite(available) ? Math.max(0, available) : 0;

                // Chercher le remboursement maximal, centime par centime,
                // sans dépasser le solde disponible, frais LR inclus.
                let lowCents = 0;
                let highCents = Math.floor(
                    Math.min(baseOutstanding, available) * 100 + 0.000001
                );
                let bestCents = 0;

                while (lowCents <= highCents) {
                    const midCents = Math.floor((lowCents + highCents) / 2);
                    const candidate = roundMoney(midCents / 100);
                    const fee = money(await calculateTransactionFee(candidate, currency, 'LR' as any, user.country, connection, user.id
                    ));
                    const totalDebit = roundMoney(candidate + fee);

                    if (totalDebit <= available + 0.005) {
                        bestCents = midCents;
                        lowCents = midCents + 1;
                    } else {
                        highCents = midCents - 1;
                    }
                }

                const payable = roundMoney(bestCents / 100);
                if (payable > 0) {
                    await connection.query('SAVEPOINT auto_loan_debit');
                    const tx = await createTransaction({
                        user, typeCode: 'LR' as any, amount: payable, currency,
                        description: `Remboursement automatique prêt #${loanData.id} — échéance ${inst.installment_number}`,
                        metadata: { loan_id: loanData.id, installment_id: Number(inst.id), installment_number: Number(inst.installment_number), method: 'automatic' },
                        connection
                    });
                    if (tx.success) {
                        await connection.query('RELEASE SAVEPOINT auto_loan_debit');
                        processed++;
                        debited = roundMoney(debited + payable);

                        const oldPaid = money(inst.paid_amount);
                        const newPaid = roundMoney(oldPaid + payable);
                        const remainingAfter = roundMoney(money(inst.amount) + money(inst.penalty_amount) - newPaid);
                        const status = remainingAfter <= 0.005 ? 'paid' : 'overdue';

                        await connection.query(
                            `UPDATE loan_installments
                             SET paid_amount=$1,status=$2,updated_at=NOW()
                             WHERE id=$3`,
                            [newPaid, status, inst.id]
                        );

                        await connection.query(
                            `UPDATE loans
                             SET remaining_balance=GREATEST(0,remaining_balance-$1)
                             WHERE id=$2`,
                            [payable, loanData.id]
                        );

                        await connection.query(
                            `INSERT INTO loan_repayments
                             (loan_id,amount,type,transaction_id)
                             VALUES ($1,$2,'repayment',$3)`,
                            [loanData.id, payable, tx.transactionId || null]
                        );

                        available = roundMoney(available - payable - money(tx.fee));

                        events.push({
                            user,
                            subject:'Remboursement LoanMe automatique',
                            message:`CashPay: ${payable.toFixed(2)} ${currency} ont été prélevés automatiquement pour l’échéance ${inst.installment_number} du prêt #${loanData.id}.${remainingAfter > 0.005 ? ` Reste: ${remainingAfter.toFixed(2)} ${currency}.` : ' Échéance soldée.'} Réf: ${tx.reference || 'N/A'}.`,
                            data:{
                                loan_id:loanData.id,
                                installment_id:Number(inst.id),
                                transaction_id:tx.transactionId,
                                reference:tx.reference,
                                type:'loan_auto_repayment',currency,amount:payable
                            }
                        });

                        if (remainingAfter <= 0.005) continue;
                    } else {
                        await connection.query('ROLLBACK TO SAVEPOINT auto_loan_debit');
                        await connection.query('RELEASE SAVEPOINT auto_loan_debit');
                        failed++;
                        // Ne jamais ignorer silencieusement un prélèvement refusé.
                        if(inst.status!=='overdue') events.push({
                            user,
                            subject:'Échec du remboursement LoanMe',
                            message:`CashPay: le remboursement de l’échéance ${inst.installment_number} du prêt #${loanData.id} n’a pas pu être effectué. ${tx.error || 'Erreur de transaction.'}`,
                            data:{
                                loan_id:loanData.id,
                                installment_id:Number(inst.id),
                                type:'loan_repayment_error',
                                error:tx.error || 'Transaction refusée'
                            }
                        });
                    }
                }

                const { rows: freshRows } = await connection.query('SELECT * FROM loan_installments WHERE id=$1 FOR UPDATE', [inst.id]);
                if (!freshRows.length) continue;
                const current = freshRows[0];
                const remainingBeforePenalty = roundMoney(money(current.amount) + money(current.penalty_amount) - money(current.paid_amount));
                if (remainingBeforePenalty <= 0.005) continue;
                const remainingAfterPenalty = remainingBeforePenalty;
                await connection.query(`UPDATE loan_installments SET status='overdue',updated_at=NOW() WHERE id=$1 AND status <> 'overdue' AND COALESCE(amount,0)+COALESCE(penalty_amount,0)-COALESCE(paid_amount,0)>0`, [inst.id]);
                if (current.status !== 'overdue') {
                    events.push({user,subject:'Échéance LoanMe impayée',message:`CashPay Alerte: l’échéance ${inst.installment_number} du prêt #${loanData.id} reste impayée. Montant restant: ${remainingAfterPenalty.toFixed(2)} ${currency}.`,data:{loan_id:loanData.id,installment_id:Number(inst.id),type:'loan_overdue',amount:remainingAfterPenalty}});
                }
            }
        }

        await connection.query(`UPDATE loans l SET status='repaid' WHERE LOWER(l.status::text) IN ('approved','defaulted','overdue') AND l.remaining_balance<=0 AND ($1::integer IS NULL OR l.user_id=$1) AND NOT EXISTS(SELECT 1 FROM loan_installments i WHERE i.loan_id=l.id AND COALESCE(i.amount,0)+COALESCE(i.penalty_amount,0)-COALESCE(i.paid_amount,0)>0.005)`,[userId??null]);
        await connection.query('COMMIT');
        for (const event of events) {
            void notifyLoanUser(event.user, event.subject, event.message, event.data)
                .catch((notificationError) => {
                    console.error('[Loan Repayment] Notification failed:', notificationError);
                });
        }
        return {
            success: failed === 0,
            processed,
            debited,
            debitedByCurrency: Object.fromEntries(events.filter(e=>e.data.type==='loan_auto_repayment').reduce((map,e)=>map.set(e.data.currency,roundMoney((map.get(e.data.currency)||0)+e.data.amount)),new Map<string,number>())) ,
            failed,
            events: events.length
        };
    } catch (error) {
        await connection.query('ROLLBACK');
        console.error('[Auto Loan Recoup]', {userId,code:(error as any)?.code || (error instanceof Error && error.message.startsWith('Échéancier manquant') ? 'MISSING_SCHEDULE' : error instanceof Error && error.message.startsWith('Dette et échéancier') ? 'DEBT_MISMATCH' : 'REPAYMENT_FAILED')});
        return { success: false, error: error instanceof Error && (error.message.startsWith('Échéancier manquant') || error.message.startsWith('Dette et échéancier')) ? error.message : 'Recouvrement interrompu. Consultez les journaux du service.' };
    } finally { connection.release(); }
}

export async function approveLoanRequest(loanId: number, adminUserId: number): Promise<{ success: boolean; error?: string }> {
    const actor=await requireSuperAgent(adminUserId);
    const target=(await db.query('SELECT user_id FROM loans WHERE id=$1',[loanId])).rows[0];if(!target)return {success:false,error:'Prêt introuvable.'};
    await assertManagedUser(actor.id,Number(target.user_id));
    const connection = await db.getConnection();
    try {
        await connection.query('BEGIN');
        // Les tables LoanMe sont déjà provisionnées en production. On évite les ALTER/DDL
        // pendant une approbation afin de ne jamais bloquer la transaction sur un verrou DDL.
        await connection.query("SET LOCAL lock_timeout = '5000ms'");
        await connection.query("SET LOCAL statement_timeout = '30000ms'");
        const { rows: loanRows } = await connection.query(`SELECT l.*,to_jsonb(u) AS borrower FROM loans l JOIN users u ON l.user_id=u.id WHERE l.id=$1 AND LOWER(l.status::text)='pending' FOR UPDATE OF l`, [loanId]);
        if (!loanRows.length) {
            const cur = (await connection.query('SELECT status FROM loans WHERE id=$1', [loanId])).rows[0];
            throw new Error(cur ? `Ce crédit n’est plus en attente (statut actuel : ${cur.status}).` : 'Crédit introuvable.');
        }
        const loan = loanRows[0];
        const user: User = loan.borrower as User;
        const fresh=(await connection.query("SELECT role,country,province FROM users WHERE id=$1 AND LOWER(status)='active'",[actor.id])).rows[0];
        if(!fresh||fresh.role!==actor.role||countryIdentity(fresh.country||'')!==countryIdentity(actor.country||'')||String(fresh.province||'')!==String(actor.province||'')||Number(loan.user_id)!==Number(target.user_id))throw new Error('Autorisation modifiée. Actualisez la demande.');
        const plan = resolveRepaymentPlan(Number(loan.duration), loan.repayment_frequency, loan.installment_count);
        const totalRepayment = roundMoney(money(loan.amount) * (1 + money(loan.interest_rate) / 100));
        const installmentAmount = roundMoney(totalRepayment / plan.count);

        await connection.query(`UPDATE loans SET status='approved',approval_date=NOW(),remaining_balance=$1,repayment_frequency=$2,installment_count=$3,installment_amount=$4,monthly_payment=$4 WHERE id=$5`, [totalRepayment, plan.frequency, plan.count, installmentAmount, loanId]);
        const transactionResult = await createTransaction({ user, typeCode:'LP', amount:money(loan.amount), currency:loan.currency, description:`Décaissement du prêt #${loanId}`, metadata:{loan_id:loanId,approved_by:adminUserId}, connection });
        if (!transactionResult.success || !transactionResult.transactionId) throw new Error(transactionResult.error || 'Échec du décaissement des fonds du prêt.');
        await createLoanInstallmentSchedule(connection, loanId, new Date(), totalRepayment, plan.frequency, plan.count);
        // La décision financière est définitivement validée avant toute notification externe.
        // Les fournisseurs SMS/WhatsApp/e-mail ne doivent jamais bloquer la réponse du Server Action.
        await connection.query('COMMIT');

        const approvalMessage = `CashPay: Bonne nouvelle ! Votre prêt de ${loan.amount} ${loan.currency} a été approuvé et les fonds ont été ajoutés à votre portefeuille. Première échéance dans ${plan.frequency === 'weekly' ? '7 jours' : plan.frequency === 'quarterly' ? '3 mois' : '1 mois'}.`;
        void notifyLoanUser(
            user,
            'Votre prêt LoanMe est approuvé',
            approvalMessage,
            { type:'loan_approved', loan_id:loanId, transaction_id:transactionResult.transactionId }
        ).catch((notificationError) => {
            console.error('[Loan Approval] Notification failed after successful approval:', notificationError);
        });

        return { success:true };
    } catch (error:any) {
        await connection.query('ROLLBACK');
        const dbError = await handleDbError(error, 'approving loan');
        return { success:false,error:dbError.error||error.message };
    } finally { connection.release(); }
}

/** Manual/early repayment. The oldest outstanding installment is always paid first. */
export async function repayLoan(userId:number, loanId:number, requestedAmount:number, context?:symbol,acceptedPayment?:{amount:number;currency:string;fee:number;quoteToken?:string}):Promise<{success:boolean;error?:string;paid?:number;remaining?:number;currency?:string;fee?:number;reference?:string}> {
    await authorizeLoanMutation(userId,context);
    const connection = await db.getConnection();
    try {
        await connection.query('BEGIN');
        const {intent,receipt}=await repaymentReplay(connection,userId,loanId,null,acceptedPayment);if(receipt){await connection.query('COMMIT');return receipt;}
        const { rows: loanRows } = await connection.query(`SELECT l.*,to_jsonb(u) AS borrower FROM loans l JOIN users u ON u.id=l.user_id WHERE l.id=$1 AND l.user_id=$2 AND LOWER(l.status::text) IN ('approved','defaulted','overdue') FOR UPDATE`, [loanId,userId]);
        if(!loanRows.length) throw new Error('Prêt introuvable ou non remboursable.');
        const loan=loanRows[0];
        await ensureLoanInstallments(connection,loan);
        const amount=roundMoney(requestedAmount);
        if(!Number.isFinite(requestedAmount)||amount<=0) throw new Error('Montant de remboursement invalide.');
        const max=money(loan.remaining_balance);
        if(intent&&intent.remainingBefore!==max)throw new Error('La dette a changé. Actualisez le devis.');
        if(amount>max+0.01) throw new Error(`Le montant dépasse la dette restante (${max.toFixed(2)} ${loan.currency}).`);
        const user:User=loan.borrower as User;
        const tx=await createTransaction({user,typeCode:'LR',amount,currency:loan.currency,description:`Remboursement manuel prêt #${loanId}`,metadata:{loanPaymentId:intent?.id,loan_id:loanId,method:'manual',requested_amount:amount},connection});
        if(!tx.success) throw new Error(tx.error||'Débit du compte impossible.');
        if(acceptedPayment&&(acceptedPayment.amount!==amount||acceptedPayment.currency!==loan.currency||(!Number.isFinite(acceptedPayment.fee)||Math.abs(acceptedPayment.fee-Number(tx.fee))>0.000001)))throw new Error('Montant ou frais modifiés. Actualisez le devis.');

        let left=amount;
        const {rows:insts}=await connection.query(`SELECT * FROM loan_installments WHERE loan_id=$1 AND status <> 'paid' ORDER BY due_date,installment_number FOR UPDATE`,[loanId]);
        for(const inst of insts){
            if(left<=0) break;
            const outstanding=roundMoney(money(inst.amount)+money(inst.penalty_amount)-money(inst.paid_amount));
            if(outstanding<=0) continue;
            const pay=Math.min(left,outstanding);
            const newPaid=roundMoney(money(inst.paid_amount)+pay);
            const status=newPaid+0.005>=money(inst.amount)+money(inst.penalty_amount)?'paid':(new Date(inst.due_date)<=new Date()?'overdue':'partial');
            await connection.query(`UPDATE loan_installments SET paid_amount=$1,status=$2,updated_at=NOW() WHERE id=$3`,[newPaid,status,inst.id]);
            left=roundMoney(left-pay);
        }
        if(left>0.005)throw new Error('Échéancier incohérent : aucun débit confirmé. Contactez le support.');
        await connection.query(`UPDATE loans SET remaining_balance=GREATEST(0,remaining_balance-$1) WHERE id=$2`,[amount,loanId]);
        await connection.query(`INSERT INTO loan_repayments (loan_id,amount,type,transaction_id) VALUES ($1,$2,'repayment',$3)`,[loanId,amount,tx.transactionId||null]);
        await connection.query(`UPDATE loans SET status='repaid' WHERE id=$1 AND remaining_balance<=0`,[loanId]);
        const {rows:remainingRows}=await connection.query('SELECT remaining_balance FROM loans WHERE id=$1',[loanId]);
        if(intent)await connection.query("UPDATE transactions SET metadata=metadata || $2::jsonb WHERE id=$1",[tx.transactionId,JSON.stringify({remainingAfter:money(remainingRows[0]?.remaining_balance)})]);
        await connection.query('COMMIT');
        void notifyLoanUser(user, 'Remboursement LoanMe effectué', `CashPay: votre remboursement de ${amount.toFixed(2)} ${loan.currency} a été effectué. Dette restante: ${money(remainingRows[0]?.remaining_balance).toFixed(2)} ${loan.currency}.`, { type:'loan_repayment', loan_id:loanId, transaction_id:tx.transactionId, reference:tx.reference });
        return {success:true,paid:amount,remaining:money(remainingRows[0]?.remaining_balance),currency:loan.currency,fee:Number(tx.fee),reference:tx.reference};
    }catch(error:any){await connection.query('ROLLBACK');return {success:false,error:error?.message||'Remboursement impossible.'};}
    finally{connection.release();}
}

export async function getLoanHistory(userId:number):Promise<LoanHistory[]> {
    try {
        const {rows:loans}=await db.query('SELECT * FROM loans WHERE user_id=$1 ORDER BY request_date DESC',[userId]);
        const history:LoanHistory[]=[];

        for(const loan of loans){
            const {rows:repaymentRows}=await db.query('SELECT * FROM loan_repayments WHERE loan_id=$1 ORDER BY payment_date ASC,id ASC',[loan.id]);
            let {rows:scheduleRows}=await db.query('SELECT * FROM loan_installments WHERE loan_id=$1 ORDER BY installment_number ASC',[loan.id]);

            const totalAmount=roundMoney(money(loan.amount)*(1+(money(loan.interest_rate)/100)));
            const repaidAmount=repaymentRows.filter(r=>r.type==='repayment').reduce((sum,r)=>sum+money(r.amount),0);
            const schedule:LoanInstallment[]=scheduleRows.map(r=>({
                id:Number(r.id),
                installment_number:Number(r.installment_number),
                due_date:new Date(r.due_date).toISOString(),
                amount:money(r.amount),
                penalty:money(r.penalty_amount),
                paid_amount:money(r.paid_amount),
                remaining_amount:roundMoney(money(r.amount)+money(r.penalty_amount)-money(r.paid_amount)),
                status:r.status
            }));

            // Rebuild the allocation of every historical event from the same chronological
            // installment order used by repayments. This keeps the history useful even
            // though older loan_repayments rows do not contain an installment_id.
            const sim=schedule.map(x=>({number:x.installment_number,amount:x.amount,penalty:0,paid:0}));
            let debtRemaining=totalAmount;
            const repayments:LoanRepayment[]=repaymentRows.map((r:any)=>{
                const amount=money(r.amount);
                const paymentDate=new Date(r.payment_date);
                const allocations:Array<{installment_number:number;amount:number;remaining_amount:number}>=[];
                if(r.type==='penalty'){
                    const target=sim.find(x=>x.amount+x.penalty-x.paid>0 && new Date(schedule.find(y=>y.installment_number===x.number)?.due_date||0)<=paymentDate);
                    if(target){
                        target.penalty=roundMoney(target.penalty+amount);
                        allocations.push({installment_number:target.number,amount,remaining_amount:roundMoney(target.amount+target.penalty-target.paid)});
                    }
                    debtRemaining=roundMoney(debtRemaining+amount);
                }else{
                    let left=amount;
                    for(const target of sim){
                        if(left<=0.005)break;
                        const outstanding=roundMoney(target.amount+target.penalty-target.paid);
                        if(outstanding<=0.005)continue;
                        const paid=Math.min(left,outstanding);
                        target.paid=roundMoney(target.paid+paid);
                        left=roundMoney(left-paid);
                        allocations.push({installment_number:target.number,amount:paid,remaining_amount:roundMoney(target.amount+target.penalty-target.paid)});
                    }
                    debtRemaining=roundMoney(Math.max(0,debtRemaining-amount));
                }
                const installmentNumbers=allocations.map(x=>x.installment_number);
                return {
                    id:r.id,
                    amount,
                    type:r.type,
                    payment_date:paymentDate.toISOString(),
                    installment_number:installmentNumbers.length===1?installmentNumbers[0]:undefined,
                    installment_numbers:installmentNumbers.length?installmentNumbers:undefined,
                    allocations:allocations.length?allocations:undefined,
                    installment_remaining:allocations.length===1?allocations[0].remaining_amount:undefined,
                    debt_remaining:debtRemaining
                };
            });

            history.push({
                id:loan.id,
                amount:totalAmount,
                principal_amount:money(loan.amount),
                total_repayment:totalAmount,
                repaid_amount:repaidAmount,
                currency:loan.currency,
                interest_rate:loan.interest_rate,
                monthly_payment:money(loan.installment_amount||loan.monthly_payment),
                installment_amount:money(loan.installment_amount||loan.monthly_payment),
                repayment_frequency:loan.repayment_frequency,
                installment_count:loan.installment_count,
                start_date:format(new Date(loan.approval_date||loan.request_date),'yyyy-MM-dd'),
                end_date:schedule.length?format(new Date(schedule[schedule.length-1].due_date),'yyyy-MM-dd'):format(new Date(loan.approval_date||loan.request_date).setMonth(new Date(loan.approval_date||loan.request_date).getMonth()+Number(loan.duration)),'yyyy-MM-dd'),
                remaining_balance:money(loan.remaining_balance),
                status:loan.status,
                repayments,
                schedule
            } as any);
        }
        return history;
    }catch(error){await handleDbError(error,'fetching loan history');throw new Error('Impossible de charger l’historique des crédits. Réessayez.');}
}

/** Pay one scheduled installment in advance or on its due date. */
export async function repayLoanInstallment(userId:number,loanId:number,installmentId:number,context?:symbol,acceptedPayment?:{amount:number;currency:string;fee:number;quoteToken?:string}):Promise<{success:boolean;error?:string;paid?:number;remaining?:number;installmentNumber?:number;currency?:string;fee?:number;reference?:string}> {
    await authorizeLoanMutation(userId,context);
    const connection = await db.getConnection();
    try {
        await connection.query('BEGIN');
        const {intent,receipt}=await repaymentReplay(connection,userId,loanId,installmentId,acceptedPayment);if(receipt){await connection.query('COMMIT');return receipt;}
        const {rows}=await connection.query(`
          SELECT li.id,li.amount,li.penalty_amount,li.paid_amount,li.status,li.installment_number,
                 li.due_date,l.remaining_balance,l.currency,to_jsonb(u) AS borrower
          FROM loan_installments li
          JOIN loans l ON l.id=li.loan_id
          JOIN users u ON u.id=l.user_id
          WHERE li.id=$1 AND li.loan_id=$2 AND l.user_id=$3 AND LOWER(l.status::text) IN ('approved','defaulted','overdue')
          FOR UPDATE OF li,l
        `,[installmentId,loanId,userId]);
        if(!rows.length) throw new Error('Échéance introuvable.');
        const inst=rows[0];
        if(String(inst.status).toLowerCase()==='paid') throw new Error('Cette échéance est déjà payée.');
        const outstanding=roundMoney(money(inst.amount)+money(inst.penalty_amount)-money(inst.paid_amount));
        if(outstanding<=0.005) throw new Error('Cette échéance est déjà soldée.');
        const loanRemaining=money(inst.remaining_balance);
        if(intent&&intent.remainingBefore!==loanRemaining)throw new Error('La dette a changé. Actualisez le devis.');
        const amount=Math.min(outstanding,loanRemaining);
        if(amount<=0.005) throw new Error('Cette échéance ne peut plus être remboursée.');

        const user:User=inst.borrower as User;
        const tx=await createTransaction({
            user,typeCode:'LR',amount,currency:inst.currency,
            description:`Remboursement échéance #${inst.installment_number} du prêt #${loanId}`,
            metadata:{loanPaymentId:intent?.id,loan_id:loanId,installment_id:Number(inst.id),installment_number:Number(inst.installment_number),method:'installment'},
            connection
        });
        if(!tx.success) throw new Error(tx.error||'Débit du compte impossible.');
        if(acceptedPayment&&(acceptedPayment.amount!==amount||acceptedPayment.currency!==inst.currency||(!Number.isFinite(acceptedPayment.fee)||Math.abs(acceptedPayment.fee-Number(tx.fee))>0.000001)))throw new Error('Échéance ou frais modifiés. Actualisez le devis.');

        const newPaid=roundMoney(money(inst.paid_amount)+amount);
        const installmentRemaining=roundMoney(money(inst.amount)+money(inst.penalty_amount)-newPaid);
        const status=installmentRemaining<=0.005?'paid':(new Date(inst.due_date)<=new Date()?'overdue':'partial');
        await connection.query(`
          UPDATE loan_installments
          SET paid_amount=$1,status=$2,updated_at=NOW()
          WHERE id=$3
        `,[newPaid,status,inst.id]);

        await connection.query(`
          UPDATE loans
          SET remaining_balance=GREATEST(0,remaining_balance-$1)
          WHERE id=$2
        `,[amount,loanId]);

        await connection.query(`
          INSERT INTO loan_repayments (loan_id,amount,type,transaction_id)
          VALUES ($1,$2,'repayment',$3)
        `,[loanId,amount,tx.transactionId||null]);

        const {rows:remainingRows}=await connection.query(`
          SELECT remaining_balance FROM loans WHERE id=$1 FOR UPDATE
        `,[loanId]);
        const debtRemaining=money(remainingRows[0]?.remaining_balance);
        await connection.query(`
          UPDATE loans SET status='repaid'
          WHERE id=$1 AND remaining_balance<=0
        `,[loanId]);

        if(intent)await connection.query("UPDATE transactions SET metadata=metadata || $2::jsonb WHERE id=$1",[tx.transactionId,JSON.stringify({remainingAfter:debtRemaining})]);
        await connection.query('COMMIT');

        const message=debtRemaining>0.005
          ? `CashPay: remboursement de ${amount.toFixed(2)} ${inst.currency} effectué pour l’échéance ${inst.installment_number} du prêt #${loanId}. Reste de l’échéance: ${installmentRemaining.toFixed(2)} ${inst.currency}. Dette restante: ${debtRemaining.toFixed(2)} ${inst.currency}. Réf: ${tx.reference||'N/A'}.`
          : `CashPay: remboursement de ${amount.toFixed(2)} ${inst.currency} effectué pour l’échéance ${inst.installment_number} du prêt #${loanId}. Toutes les échéances sont soldées et la dette est entièrement remboursée. Réf: ${tx.reference||'N/A'}.`;
        void notifyLoanUser(user,'Remboursement LoanMe effectué',message,{
          type:'loan_repayment',
          loan_id:loanId,
          installment_id:Number(inst.id),
          installment_number:Number(inst.installment_number),
          transaction_id:tx.transactionId,
          reference:tx.reference,
          remaining_debt:debtRemaining
        });

        return {success:true,paid:amount,remaining:debtRemaining,installmentNumber:Number(inst.installment_number),currency:inst.currency,fee:Number(tx.fee),reference:tx.reference};
    }catch(error:any){
        await connection.query('ROLLBACK');
        return {success:false,error:error?.message||'Remboursement de l’échéance impossible.'};
    }finally{
        connection.release();
    }
}


export async function getAgentLoanRepaymentTarget(identifier:string,currency:string):Promise<{success:boolean;error?:string;client?:any;loan?:any}> {
    const raw=String(identifier||'').trim();
    if(!raw) return {success:false,error:'Identifiant client requis.'};
    const cleaned=raw.replace(/[^\dA-Za-z_-]/g,'');
    const {rows}=await db.query(`
      SELECT u.id,u.first_name,u.full_name,u.phone,u.email,u.country,u.id_wallet,
             l.id AS loan_id,l.currency,l.status,l.remaining_balance
      FROM users u
      JOIN loans l ON l.user_id=u.id
      WHERE (u.id_wallet=$1 OR u.phone=$1 OR u.phone=$2 OR u.phone=$3)
        AND LOWER(l.status::text) IN ('approved','defaulted','overdue') AND l.remaining_balance>0
        AND ($4='' OR UPPER(l.currency)=UPPER($4))
      ORDER BY l.id DESC LIMIT 1
    `,[cleaned,cleaned,cleaned.startsWith('0')?`243${cleaned.slice(1)}`:`+${cleaned}`,String(currency||'').toUpperCase()]);
    if(!rows.length) return {success:false,error:'Client créancier ou prêt actif introuvable.'};
    const r=rows[0];
    return {success:true,client:{id:Number(r.id),first_name:r.first_name,full_name:r.full_name,phone:r.phone,email:r.email,country:r.country,id_wallet:r.id_wallet},loan:{id:Number(r.loan_id),currency:String(r.currency).toUpperCase(),status:r.status,remaining_balance:money(r.remaining_balance)}};
}

/**
 * Agent-assisted LoanMe repayment. The client does not need funds in their wallet:
 * the agent's main wallet is debited, the client's active loan is reduced, and 7%
 * of the repayment amount is credited to the agent commission balance.
 */
export async function repayLoanByAgent(args:{agentId:number;clientId:number;loanId:number;amount:number;currency:string;pin:string;acceptedFee?:number;operationId?:string}):Promise<{success:boolean;error?:string;paid?:number;remaining?:number;commission?:number;currency?:string;reference?:string}> {
    const {agentId,clientId,loanId,pin}=args;
    const amount=roundMoney(args.amount);
    const currency=String(args.currency||'').toUpperCase();
    if(amount<=0) return {success:false,error:'Montant de remboursement invalide.'};
    const pinResult=await verifyUserPin(agentId,pin);
    if(!pinResult.success) return {success:false,error:pinResult.error||'Code PIN incorrect.'};

    const connection=await db.getConnection();
    try{
      await connection.query('BEGIN');
      if (args.operationId) {
        await connection.query('SELECT pg_advisory_xact_lock(hashtext($1))',['agent-loan:'+agentId+':'+args.operationId]);
        const replay = await connection.query("SELECT reference_code,metadata FROM transactions WHERE sender_id=$1 AND status='Completed' AND metadata->>'agentLoanOperationId'=$2 LIMIT 1",[agentId,args.operationId]);
        if (replay.rows.length) { const saved=replay.rows[0]; const data=typeof saved.metadata==='string'?JSON.parse(saved.metadata):saved.metadata;
          await connection.query('COMMIT'); return {success:true,paid:Number(data.agentLoanPaid),remaining:Number(data.agentLoanRemaining),commission:Number(data.agentLoanCommission),currency:data.agentLoanCurrency,reference:saved.reference_code}; }
      }
      const {rows:agentRows}=await connection.query('SELECT * FROM users WHERE id=$1 LIMIT 1 FOR UPDATE',[agentId]);
      if(!agentRows.length) throw new Error('Agent introuvable.');
      const agent=formatUser(agentRows[0]);
      if (!isAgentRole(agent.role) || String(agent.status).toLowerCase() !== 'active') throw new Error('Un compte Agent actif est requis.');
      const {rows:clientRows}=await connection.query('SELECT * FROM users WHERE id=$1 LIMIT 1',[clientId]);
      if(!clientRows.length) throw new Error('Client introuvable.');
      const client=formatUser(clientRows[0]);

      const {rows:loanRows}=await connection.query(`
        SELECT * FROM loans WHERE id=$1 AND user_id=$2 AND LOWER(status::text) IN ('approved','defaulted','overdue') FOR UPDATE
      `,[loanId,clientId]);
      if(!loanRows.length) throw new Error('Prêt LoanMe actif introuvable.');
      const loan=loanRows[0];
      if(String(loan.currency||'').toUpperCase()!==currency) throw new Error('La devise du remboursement ne correspond pas à celle du prêt.');
      const debt=roundMoney(money(loan.remaining_balance));
      if(debt<=0.005) throw new Error('La dette est déjà soldée.');
      if(amount>debt+0.005) throw new Error(`Le montant dépasse la dette restante (${debt.toFixed(2)} ${currency}).`);

      const {rows:walletRows}=await connection.query('SELECT balances FROM wallets WHERE user_id=$1::integer FOR UPDATE',[agentId]);
      if(!walletRows.length) throw new Error('Portefeuille agent introuvable.');
      const country=String(agent.country||'').trim().toUpperCase();
      const commission=money(await calculateTransactionFee(amount,currency,'LRAC' as any,country,connection));
      if(commission<=0 && amount>0) throw new Error("Le taux de commission Agent LoanMe n'est pas configuré.");
      const commissionRate=roundMoney((commission/amount)*100);
      const newDebt=roundMoney(Math.max(0,debt-amount));
      const reference=generateReferenceCode('AG_LR');

      // Le débit doit obligatoirement passer par le moteur de transaction central.
      // Il renseigne notamment sender_wallet_id et applique les règles de frais.
      const debitTx=await createTransaction({
        user:agent,
        typeCode:'LR_AGENT' as any,
        amount,
        currency,
        description:`Remboursement LoanMe pour ${client.full_name||client.first_name||'Client'}`,
        metadata:{channel:args.operationId?'mobile':'USSD',agentLoanOperationId:args.operationId,loan_id:loanId,client_id:clientId,method:'agent',commission_rate:commissionRate,commission_amount:commission},
        referenceCode:reference,
        connection
      });
      if(!debitTx.success || !debitTx.transactionId) {
        throw new Error(debitTx.error||'Échec du débit du portefeuille agent.');
      }
      if (args.acceptedFee !== undefined && Math.abs(Number(debitTx.fee)-args.acceptedFee)>0.000001) throw new Error('Frais modifiés. Actualisez et confirmez le devis.');
      const debitTransactionId=debitTx.transactionId;

      // createTransaction a déjà débité le Wallet principal avec les frais.
      // Ici, on crédite uniquement le portefeuille de commission, par devise.
      const {rows:commissionWalletRows}=await connection.query('SELECT commission_balance FROM wallets WHERE user_id=$1::integer FOR UPDATE',[agentId]);
      if(!commissionWalletRows.length) throw new Error('Portefeuille agent introuvable.');
      const commissionBalances=typeof commissionWalletRows[0].commission_balance==='string'?JSON.parse(commissionWalletRows[0].commission_balance):(commissionWalletRows[0].commission_balance||{});
      commissionBalances[currency]=roundMoney(money(commissionBalances[currency])+commission);
      await connection.query('UPDATE wallets SET commission_balance=$1::jsonb WHERE user_id=$2::integer',[JSON.stringify(commissionBalances),agentId]);
      const agentNewBalance=money(debitTx.senderNewBalance);

      const newPaidRows=await connection.query(`
        SELECT id,installment_number,amount,penalty_amount,paid_amount,status,due_date
        FROM loan_installments
        WHERE loan_id=$1 AND status<>'paid' AND (amount+penalty_amount-paid_amount)>0
        ORDER BY installment_number FOR UPDATE
      `,[loanId]);
      let left=amount;
      let selectedInstallment:any=null;
      for(const inst of newPaidRows.rows){
        if(left<=0.005) break;
        const outstanding=roundMoney(money(inst.amount)+money(inst.penalty_amount)-money(inst.paid_amount));
        if(outstanding<=0.005) continue;
        const applied=roundMoney(Math.min(left,outstanding));
        const paidAfter=roundMoney(money(inst.paid_amount)+applied);
        const remainingAfter=roundMoney(Math.max(0,money(inst.amount)+money(inst.penalty_amount)-paidAfter));
        const status=remainingAfter<=0.005?'paid':(new Date(inst.due_date)<=new Date()?'overdue':'partial');
        await connection.query('UPDATE loan_installments SET paid_amount=$1,status=$2,updated_at=NOW() WHERE id=$3',[paidAfter,status,inst.id]);
        if(!selectedInstallment) selectedInstallment={id:Number(inst.id),number:Number(inst.installment_number),remaining:remainingAfter};
        left=roundMoney(left-applied);
      }
      await connection.query(`UPDATE loans SET remaining_balance=GREATEST(0,remaining_balance-$1),status=CASE WHEN GREATEST(0,remaining_balance-$1)<=0 THEN 'repaid' ELSE status END WHERE id=$2`,[amount,loanId]);
      await connection.query(`INSERT INTO loan_repayments (loan_id,amount,type,transaction_id) VALUES ($1,$2,'repayment',$3)`,[loanId,amount,debitTransactionId]);

      if (args.operationId) await connection.query('UPDATE transactions SET metadata=metadata || $2::jsonb WHERE id=$1',[debitTransactionId,JSON.stringify({agentLoanPaid:amount,agentLoanRemaining:newDebt,agentLoanCommission:commission,agentLoanCurrency:currency})]);
      await connection.query('COMMIT');

      const clientDebtMessage=newDebt>0.005
        ? `CashPay: ${amount.toFixed(2)} ${currency} de votre prêt #${loanId} ont été remboursés par l'agent ${agent.full_name||agent.first_name||'Agent'}. Dette restante: ${newDebt.toFixed(2)} ${currency}. Réf: ${reference}.`
        : `CashPay: ${amount.toFixed(2)} ${currency} ont été remboursés par l'agent ${agent.full_name||agent.first_name||'Agent'}. Votre prêt #${loanId} est entièrement remboursé. Réf: ${reference}.`;
      void notifyLoanUser(client,'Remboursement LoanMe par agent',clientDebtMessage,{type:'agent_loan_repayment',loan_id:loanId,installment_id:selectedInstallment?.id,installment_number:selectedInstallment?.number,amount,currency,remaining_debt:newDebt,agent_id:agentId,reference});
      void notifyLoanUser(agent,'Remboursement LoanMe — débit et commission',`CashPay: ${amount.toFixed(2)} ${currency} ont été débités de votre Wallet pour rembourser le prêt #${loanId} de ${client.full_name||client.first_name||'Client'}. Commission créditée: ${commission.toFixed(2)} ${currency} (${commissionRate.toFixed(2)}%). Solde Wallet restant: ${agentNewBalance.toFixed(2)} ${currency}. Réf débit: ${reference}.`,{type:'agent_loan_repayment',loan_id:loanId,client_id:clientId,amount,currency,commission,commission_rate:commissionRate,reference,commission_transaction_id:null});

      return {success:true,paid:amount,remaining:newDebt,commission,currency,reference};
    }catch(error:any){
      await connection.query('ROLLBACK');
      return {success:false,error:error?.message||'Remboursement LoanMe par agent impossible.'};
    }finally{connection.release();}
}

export async function sendLoanRepaymentReminders():Promise<{success:boolean;message:string;error?:string}> {
    try {
        const {rows}=await db.query(`
          SELECT l.id,l.currency,u.phone,u.email,u.first_name,li.installment_number,
                 (li.amount+li.penalty_amount-li.paid_amount) AS outstanding,li.due_date
          FROM loan_installments li JOIN loans l ON l.id=li.loan_id JOIN users u ON u.id=l.user_id
          WHERE LOWER(l.status::text) IN ('approved','defaulted','overdue') AND li.status<>'paid' AND li.due_date::date BETWEEN CURRENT_DATE AND CURRENT_DATE+INTERVAL '3 days'
          ORDER BY li.due_date
        `);
        for(const loan of rows){
            const msg=`CashPay Rappel: votre échéance ${loan.installment_number} du prêt #${loan.id} de ${money(loan.outstanding).toFixed(2)} ${loan.currency} est due le ${format(new Date(loan.due_date),'EEEE dd MMMM yyyy',{locale:fr})}.`;
            await notifyLoanUser(loan,'Rappel LoanMe',msg,{type:'loan_reminder',loan_id:loan.id,installment_number:loan.installment_number});
        }
        return {success:true,message:`Sent ${rows.length} loan repayment reminders.`};
    }catch(error){const dbError=await handleDbError(error,'sending loan reminders');return{success:false,message:'Failed to send reminders.',error:dbError.error||'An unknown error occurred'};}
}

export async function getLoanQuote(userId:number,currency:string,amount:number,duration:number,context?:symbol){
 await authorizeLoanMutation(userId,context);
 const offer=await getLoanOffer(userId,currency);if(!offer.eligible||!offer.durations.includes(duration))throw new Error(offer.reason||'Durée non autorisée.');
 const rate=offer.interestRates?.[duration];if(rate===undefined)throw new Error('Taux non configuré.');
 const plan={...loanPlan(amount,duration,rate)};plan.guaranteeAmount=0;await assertLoanAllowed(userId,currency,plan.principal);
 const owner=(await db.query('SELECT country FROM users WHERE id=$1',[userId])).rows[0];
 const penaltyExample=Number(await calculateTransactionFee(plan.installmentAmount, offer.currency, 'PENALTY', owner?.country, undefined, owner?.id));
 return {...plan,currency:offer.currency,durationMonths:duration,autoRepaymentGraceDays:AUTO_REPAYMENT_GRACE_DAYS,penaltyGraceDays:7,penaltyIntervalDays:Math.max(1,Math.floor(Number(process.env.LOAN_PENALTY_INTERVAL_DAYS||7))||7),penaltyExample};
}
