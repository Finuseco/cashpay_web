import { notifyCustomer, isRejectCode, rejectContent, providerName, money, dateFr, originLabel } from '@/lib/intl-notify';
import { db } from '@/lib/db';
import * as bcrypt from 'bcryptjs';
import { pinMatches } from '@/lib/pin-check';
import crypto from 'crypto';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { isGlobalAgentRole } from '@/lib/roles';
import { countryToCode } from '@/lib/utils';
import { sendEmail } from '@/services/email';

export class ClaimError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
const CUR = /^[A-Z]{3,5}$/;

/** Agent global actif uniquement (ni Agent simple, ni gestionnaire). */
export async function requireGlobalAgent() {
  const session = await getAuthenticatedUser();
  if (!session?.id) throw new ClaimError('Authentification requise.', 401);
  const { rows } = await db.query(
    'SELECT id, role, status, country, province, full_name, id_wallet, email FROM users WHERE id=$1', [session.id]);
  const u = rows[0];
  if (!u || !isGlobalAgentRole(u.role)) throw new ClaimError('Réservé aux agents globaux.', 403);
  if (norm(u.status) !== 'active') throw new ClaimError('Compte inactif.', 403);
  if (!String(u.province || '').trim()) throw new ClaimError('Province de l’agent global non configurée.', 403);
  return u;
}

function scopeSql(agent: any) {
  const code = countryToCode(agent.country) || agent.country;
  return {
    sql: `LOWER(TRIM(COALESCE(c.claim_province, u.province, ''))) = $1 AND LOWER(TRIM(u.country)) = ANY($2::text[])`,
    values: [norm(agent.province), [...new Set([agent.country, code].filter(Boolean).map(norm))]],
  };
}

export async function listClaimsForGlobalAgent(agent: any, status: string) {
  const s = scopeSql(agent);
  const st = ['pending', 'approved', 'rejected'].includes(status) ? status : 'pending';
  const { rows } = await db.query(
    `SELECT c.id, c.provider, c.tracking_number, c.expected_amount, c.expected_currency, c.sender_country,
            c.receive_in_currency, c.claim_province, c.status, c.created_at, c.settled_amount, c.settled_currency, c.rejection_reason,
            u.full_name, u.phone, u.id_wallet, u.country AS u_country, u.province AS u_province,
            d.id_type, d.id_number, d.id_front_image, d.id_back_image
       FROM international_transfer_claims c JOIN users u ON u.id = c.user_id
       LEFT JOIN LATERAL (SELECT id_type, id_number, id_front_image, id_back_image FROM user_documents
                           WHERE id = c.user_document_id OR user_id = c.user_id ORDER BY (id = c.user_document_id) DESC, id DESC LIMIT 1) d ON TRUE
      WHERE ${s.sql} AND LOWER(c.status) = $3
      ORDER BY c.id DESC LIMIT 200`, [...s.values, st]);
  return rows.map(r => ({
    id: Number(r.id), provider: r.provider, trackingNumber: r.tracking_number,
    expectedAmount: Number(r.expected_amount), expectedCurrency: r.expected_currency,
    senderCountry: r.sender_country, receiveInCurrency: r.receive_in_currency || r.expected_currency,
    status: r.status, createdAt: r.created_at, customerName: r.full_name, customerPhone: r.phone,
    customerWallet: r.id_wallet, settledAmount: r.settled_amount != null ? Number(r.settled_amount) : null,
    settledCurrency: r.settled_currency, rejectionReason: r.rejection_reason,
    customerCountry: r.u_country, customerProvince: r.claim_province || r.u_province,
    idType: r.id_type, idNumber: r.id_number,
    idFrontImage: /^(https?:)?\//.test(String(r.id_front_image || '')) ? r.id_front_image : null,
    idBackImage: /^(https?:)?\//.test(String(r.id_back_image || '')) ? r.id_back_image : null,
  }));
}

async function checkPin(agentId: number, pin: string) {
  if (!/^\d{4}$/.test(String(pin || ''))) throw new ClaimError('Saisissez votre PIN à 4 chiffres.');
  const { rows } = await db.query('SELECT pin_hash FROM users WHERE id=$1', [agentId]);
  if (!rows[0]?.pin_hash || !(await pinMatches(rows[0].pin_hash, pin))) throw new ClaimError('PIN incorrect.', 403);
}

async function notify(userId: number, title: string, description: string, email?: string | null, name?: string) {
  try { await db.query("INSERT INTO notifications(user_id,title,description,type,link,is_read) VALUES($1,$2,$3,'general','/receive',FALSE)", [userId, title, description]); } catch (e) { console.error('[claims] notif', e); }
  if (email) {
    try { await sendEmail(email, title, 'general', { title, greeting: `Bonjour ${name || ''}`.trim(), message: description, signature: 'L’équipe CashPay All' }); }
    catch (e) { console.error('[claims] email', e); }
  }
}

export interface ApproveInput { claimId: number; pin: string; trackingNumber: string; amount: number; currency: string; }

/**
 * Approuve : l'agent global confirme avoir reçu les fonds ; son wallet est débité
 * et celui du demandeur crédité, en une seule transaction SQL, une seule fois.
 * Les données saisies par l'agent doivent correspondre à celles du client.
 */
export async function approveClaimAsGlobalAgent(agent: any, input: ApproveInput) {
  await checkPin(agent.id, input.pin);
  const conn = await db.getConnection();
  let result: any;
  try {
    await conn.query('BEGIN');
    const { rows } = await conn.query(
      `SELECT c.*, u.id AS owner_id, u.full_name AS owner_name, u.email AS owner_email, u.id_wallet AS owner_wallet,
              u.country AS owner_country, u.province AS owner_province
         FROM international_transfer_claims c JOIN users u ON u.id = c.user_id
        WHERE c.id = $1 FOR UPDATE OF c`, [input.claimId]);
    const c = rows[0];
    if (!c) throw new ClaimError('Réclamation introuvable.', 404);
    const s = scopeSql(agent);
    const inScope = (await conn.query(
      `SELECT 1 FROM international_transfer_claims c JOIN users u ON u.id=c.user_id WHERE c.id=$3 AND ${s.sql}`,
      [...s.values, input.claimId])).rows.length > 0;
    if (!inScope) throw new ClaimError('Cette réclamation n’est pas dans votre province.', 403);
    if (Number(c.owner_id) === Number(agent.id)) throw new ClaimError('Vous ne pouvez pas traiter votre propre réclamation.', 403);
    if (norm(c.status) !== 'pending') throw new ClaimError('Cette réclamation a déjà été traitée.', 409);
    const hasCase = await conn.query('SELECT 1 FROM inter_claim_cases WHERE claim_id=$1', [input.claimId]);
    if (hasCase.rows.length) throw new ClaimError('Dossier déjà pris en charge par un agent inter.', 409);

    // Les données saisies doivent correspondre à celles du client.
    if (String(input.trackingNumber || '').trim().toLowerCase() !== String(c.tracking_number).trim().toLowerCase())
      throw new ClaimError('Le numéro de suivi saisi ne correspond pas à celui du client.');
    const expected = Math.round(Number(c.expected_amount) * 100);
    if (!Number.isFinite(input.amount) || Math.round(input.amount * 100) !== expected)
      throw new ClaimError('Le montant saisi ne correspond pas à celui déclaré par le client.');
    const expCur = String(c.expected_currency || '').toUpperCase();
    if (String(input.currency || '').toUpperCase() !== expCur)
      throw new ClaimError('La devise saisie ne correspond pas à celle déclarée par le client.');

    // Montant versé au client : devise de réception choisie (conversion si nécessaire).
    const payCur = String(c.receive_in_currency || expCur).toUpperCase();
    if (!CUR.test(payCur)) throw new ClaimError('Devise de réception invalide.');
    let payout = Number(c.expected_amount);
    if (payCur !== expCur) {
      const code = countryToCode(agent.country) || agent.country;
      const r = await conn.query('SELECT rate FROM exchange_rates WHERE country_code=$1 AND from_currency=$2 AND to_currency=$3 LIMIT 1', [code, expCur, payCur]);
      const rate = Number(r.rows[0]?.rate);
      if (!rate || rate <= 0) throw new ClaimError('Taux de change indisponible pour cette conversion. Contactez l’administration.');
      payout = Math.round(payout * rate * 100) / 100;
    }
    if (!(payout > 0)) throw new ClaimError('Montant invalide.');

    // Verrouillage des deux wallets dans l'ordre des identifiants.
    const ids = [Number(agent.id), Number(c.owner_id)].sort((a, b) => a - b);
    await conn.query('SELECT user_id FROM wallets WHERE user_id = ANY($1::int[]) ORDER BY user_id FOR UPDATE', [ids]);

    const debit = await conn.query(
      `UPDATE wallets SET balances = jsonb_set(COALESCE(balances,'{}'::jsonb), ARRAY[$2::text],
         to_jsonb(COALESCE((balances->>$2)::numeric,0) - $3::numeric))
       WHERE user_id=$1 AND COALESCE((balances->>$2)::numeric,0) >= $3::numeric RETURNING user_id`,
      [agent.id, payCur, payout]);
    if (!debit.rows.length) throw new ClaimError(`Solde insuffisant en ${payCur} sur votre compte agent global. Approvisionnez-le puis réessayez.`, 402);
    const credit = await conn.query(
      `UPDATE wallets SET balances = jsonb_set(COALESCE(balances,'{}'::jsonb), ARRAY[$2::text],
         to_jsonb(COALESCE((balances->>$2)::numeric,0) + $3::numeric))
       WHERE user_id=$1 RETURNING user_id`, [c.owner_id, payCur, payout]);
    if (!credit.rows.length) throw new ClaimError('Le portefeuille du client est introuvable.', 409);

    const ref = `WU${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const tx = await conn.query(
      `INSERT INTO transactions (reference_code, type_code, status, amount, currency, fee, description,
         sender_id, receiver_id, sender_wallet_id, receiver_wallet_id, metadata)
       VALUES ($1,'INTL_CLAIM_SETTLEMENT','Completed',$2,$3,0,$4,$5,$6,$7,$8,$9::jsonb) RETURNING id`,
      [ref, payout, payCur, `Règlement réclamation ${c.provider} #${c.id}`, agent.id, c.owner_id, agent.id_wallet, c.owner_wallet,
        JSON.stringify({ claimId: c.id, provider: c.provider, trackingNumber: c.tracking_number })]);
    await conn.query(
      `UPDATE international_transfer_claims SET status='approved', settled_amount=$2, settled_currency=$3,
         settled_by=$4, settled_at=NOW(), settlement_reference=$5 WHERE id=$1`,
      [c.id, payout, payCur, agent.id, ref]);
    await conn.query(
      "INSERT INTO inter_claim_audit(claim_id,actor_user_id,action,detail) VALUES($1,$2,'GLOBAL_AGENT_SETTLED',$3::jsonb)",
      [c.id, agent.id, JSON.stringify({ amount: payout, currency: payCur, reference: ref, transactionId: tx.rows[0].id })]);
    await conn.query('COMMIT');
    result = { c, payout, payCur, ref };
  } catch (e) {
    try { await conn.query('ROLLBACK'); } catch {}
    throw e;
  } finally { conn.release(); }

  const fmt = `${result.payout.toLocaleString('fr-FR')} ${result.payCur}`;
  const pv = providerName(result.c.provider);
  await notifyCustomer(result.c.owner_id, {
    subject: `Réclamation ${pv} payée — ${fmt}`,
    inApp: `Votre réclamation ${result.c.provider} (n° ${result.c.tracking_number}) a été approuvée : ${fmt} ont été crédités sur votre compte. Réf. ${result.ref}.`,
    sms: `CashPay: reclamation ${pv} approuvee. ${fmt} credites sur votre compte. N° ${result.c.tracking_number}. Ref ${result.ref}.`,
    mail: {
      title: 'Votre réclamation a été payée', statusLabel: 'Réclamation approuvée', tone: 'success', provider: result.c.provider,
      greeting: `Bonjour ${result.c.owner_name || ''},`.replace(' ,', ','),
      intro: `Votre réclamation relative à l’envoi ${pv} a été vérifiée et approuvée. Les fonds sont désormais disponibles sur votre compte CashPay.`,
      rows: [['Service', pv], ['Numéro de suivi (MTCN / référence)', result.c.tracking_number], ['Pays de l’expéditeur', result.c.sender_country || ''], ['Montant déclaré', money(Number(result.c.expected_amount), String(result.c.expected_currency || ''))], ['Montant crédité', fmt], ['Référence CashPay', result.ref], ['Date de règlement', dateFr()], ['Statut', 'Payée']],
      note: 'Le montant a été ajouté à votre portefeuille et peut être utilisé immédiatement : transfert, paiement, retrait chez un agent ou conversion. Conservez ce message comme preuve de règlement.',
      origin: result.c.origin_info,
    },
  });
  await notify(agent.id, 'Règlement effectué',
    `Réclamation #${result.c.id} réglée : ${fmt} débités de votre compte agent global. Réf. ${result.ref}.`, agent.email, agent.full_name);
  return { success: true, reference: result.ref, amount: result.payout, currency: result.payCur };
}

export async function rejectClaimAsGlobalAgent(agent: any, claimId: number, pin: string, reason: string) {
  await checkPin(agent.id, pin);
  const code = isRejectCode(reason) ? reason : null;
  const legacy = String(reason || '').trim().slice(0, 300);
  if (!code && legacy.length < 3) throw new ClaimError('Choisissez le motif du rejet.');
  const s = scopeSql(agent);
  // Diagnostic précis (au lieu d'un message unique) : inexistante, hors périmètre, déjà traitée ou en dossier.
  const any = await db.query('SELECT c.id, c.provider, LOWER(c.status) AS status FROM international_transfer_claims c WHERE c.id=$1', [claimId]);
  if (!any.rows.length) throw new ClaimError('Cette réclamation n’existe pas.', 404);
  const pre = await db.query(
    `SELECT c.provider FROM international_transfer_claims c JOIN users u ON u.id=c.user_id WHERE c.id=$3 AND ${s.sql}`,
    [...s.values, claimId]);
  if (!pre.rows.length) throw new ClaimError('Cette réclamation n’est pas dans votre zone de traitement.', 403);
  if (any.rows[0].status !== 'pending') throw new ClaimError('Cette réclamation a déjà été traitée.', 409);
  const provider = pre.rows[0]?.provider || '';
  const why = code ? rejectContent(code, 'claim', provider).label : legacy;
  // Rejeter sa propre réclamation est permis (seule l'approbation est interdite).
  const { rows } = await db.query(
    `UPDATE international_transfer_claims c SET status='rejected', rejection_reason=$3, settled_by=$4, settled_at=NOW()
       FROM users u WHERE u.id=c.user_id AND c.id=$5 AND LOWER(c.status)='pending' AND ${s.sql}
       AND NOT EXISTS (SELECT 1 FROM inter_claim_cases k WHERE k.claim_id=c.id)
      RETURNING c.user_id, c.provider, c.tracking_number, c.expected_amount, c.expected_currency, c.sender_country, u.full_name`,
    [...s.values, why, agent.id, claimId]);
  if (!rows.length) throw new ClaimError('Cette réclamation est en cours de traitement dans un dossier : elle ne peut plus être rejetée ici.', 409);
  const r = rows[0];
  const pv = providerName(r.provider);
  const detail = code ? rejectContent(code, 'claim', r.provider).message : `Motif : ${why}.`;
  await notifyCustomer(r.user_id, {
    subject: `Réclamation ${pv} rejetée — ${why}`,
    inApp: `Votre réclamation ${r.provider} (n° ${r.tracking_number}) a été rejetée : ${why}. Vous pouvez la soumettre à nouveau avec les bonnes informations.`,
    sms: `CashPay: votre reclamation ${pv} (n° ${r.tracking_number}) a ete rejetee: ${why}. Vous pouvez la soumettre de nouveau.`,
    mail: {
      title: 'Votre réclamation n’a pas pu être validée', statusLabel: 'Réclamation rejetée', tone: 'danger', provider: r.provider,
      greeting: `Bonjour ${r.full_name || ''},`.replace(' ,', ','),
      intro: `Après vérification, votre réclamation relative à l’envoi ${pv} n’a pas pu être validée.`,
      rows: [['Motif', why], ['Service', pv], ['Numéro de suivi (MTCN / référence)', r.tracking_number], ['Pays de l’expéditeur', r.sender_country || ''], ['Montant déclaré', money(Number(r.expected_amount), String(r.expected_currency || ''))], ['Date', dateFr()], ['Statut', 'Rejetée']],
      note: `${detail} Vous pouvez soumettre une nouvelle réclamation une fois les informations corrigées.`,
    },
  });
  return { success: true };
}
