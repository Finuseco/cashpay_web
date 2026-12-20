import { db } from '@/lib/db';
import { verifyUserPin } from '@/lib/actions/auth.actions';
import { createTransaction } from '@/lib/actions/transaction.actions';
import { formatUser } from '@/lib/utils';
import type { User } from '@/lib/types';

/** Numéro d'un compte groupe : GR + 8 chiffres. */
const GROUP_WALLET_RE = /^GR\d{8}$/i;
export const isGroupWalletId = (v: unknown) => typeof v === 'string' && GROUP_WALLET_RE.test(v.trim());

export class GroupDepositError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

let columnsReady = false;
/** Colonnes de traçabilité du déposant (idempotent, exécuté une seule fois par processus). */
export async function ensureGroupDepositColumns() {
  if (columnsReady) return;
  await db.query(`ALTER TABLE group_transactions ADD COLUMN IF NOT EXISTS depositor_name TEXT`);
  await db.query(`ALTER TABLE group_transactions ADD COLUMN IF NOT EXISTS depositor_phone TEXT`);
  await db.query(`ALTER TABLE group_transactions ADD COLUMN IF NOT EXISTS agent_id INTEGER`);
  await db.query(`ALTER TABLE group_transactions ADD COLUMN IF NOT EXISTS channel TEXT`);
  columnsReady = true;
}

export async function findGroupByWallet(ref: string) {
  const { rows } = await db.query(
    `SELECT id, name, currency, group_wallet_id FROM groups WHERE UPPER(group_wallet_id)=UPPER($1) LIMIT 1`, [String(ref).trim()]);
  return rows[0] ? { id: Number(rows[0].id), name: String(rows[0].name), currency: String(rows[0].currency), walletId: String(rows[0].group_wallet_id) } : null;
}

/** Nom complet du déposant : obligatoire pour que chaque entrée soit consignée avec une personne. */
export function cleanDepositorName(raw: unknown): string {
  const name = String(raw ?? '').replace(/\s+/g, ' ').trim();
  const words = name.split(' ').filter(w => w.replace(/[^\p{L}]/gu, '').length >= 2);
  if (name.length > 80 || words.length < 2 || !/^[\p{L}\p{M}'’.\- ]+$/u.test(name)) {
    throw new GroupDepositError('Saisissez le nom complet de la personne qui dépose (nom et prénom).');
  }
  return name;
}

function cleanAmount(v: unknown): number {
  const n = Math.round(Number(v) * 100) / 100;
  if (!Number.isFinite(n) || n <= 0 || n > 1_000_000_000) throw new GroupDepositError('Montant invalide.');
  return n;
}

async function loadGroupFor(ref: string, currency: string) {
  const g = await findGroupByWallet(ref);
  if (!g) throw new GroupDepositError('Compte groupe introuvable.', 404);
  if (g.currency !== currency) throw new GroupDepositError(`Ce groupe reçoit uniquement des dépôts en ${g.currency}.`);
  return g;
}

async function notifyAdmins(groupId: number, groupName: string, text: string) {
  try {
    await db.query(
      `INSERT INTO notifications (user_id, title, description, type, link, is_read)
       SELECT user_id, $2, $3, 'general', '/groups', false FROM group_members WHERE group_id=$1 AND role='admin' AND status='active'`,
      [groupId, `Dépôt dans ${groupName}`, text]);
  } catch { /* la notification ne doit jamais bloquer l'opération */ }
}

/**
 * Transfert d'un utilisateur vers un compte groupe (via l'écran de transfert ordinaire).
 * Règle : seul un membre actif du groupe peut y envoyer de l'argent. Le nom du membre est consigné.
 */
export async function memberTransferToGroup(args: {
  userId: number; groupWalletId: string; amount: unknown; currency: string; pin?: string; preview: boolean; note?: string;
}) {
  const amount = cleanAmount(args.amount);
  const currency = String(args.currency || '').toUpperCase();
  const group = await loadGroupFor(args.groupWalletId, currency);
  const m = await db.query(`SELECT 1 FROM group_members WHERE group_id=$1 AND user_id=$2 AND status='active' LIMIT 1`, [group.id, args.userId]);
  if (!m.rows.length) throw new GroupDepositError('Seuls les membres de ce groupe peuvent y envoyer de l’argent.', 403);

  const w = await db.query(`SELECT balances FROM wallets WHERE user_id=$1 LIMIT 1`, [args.userId]);
  const bal = (() => { const b = w.rows[0]?.balances; const o = typeof b === 'string' ? JSON.parse(b) : (b || {}); return Number(o[currency] || 0); })();
  if (bal < amount) throw new GroupDepositError('Solde insuffisant');

  if (args.preview) return { preview: true as const, group, amount, currency };

  if (!args.pin) throw new GroupDepositError('Le code PIN est requis.');
  const p = await verifyUserPin(args.userId, args.pin);
  if (!p.success) throw new GroupDepositError(p.error || 'Code PIN incorrect.', 401);

  await ensureGroupDepositColumns();
  const { rows: ur } = await db.query('SELECT * FROM users WHERE id=$1 LIMIT 1', [args.userId]);
  if (!ur.length) throw new GroupDepositError('Utilisateur introuvable.', 404);
  const user = formatUser(ur[0]) as User;
  const name = String(ur[0].full_name || '').trim() || 'Membre';
  const note = String(args.note || '').trim().slice(0, 120);

  const conn = await db.getConnection();
  try {
    await conn.query('BEGIN');
    const tx = await createTransaction({
      user, typeCode: 'GROUP_CONTRIBUTION', amount, currency,
      description: `Cotisation de ${name} au groupe ${group.name}`,
      receiver_wallet_id: group.walletId,
      metadata: { groupId: group.id, depositor_name: name, channel: 'transfer', note }, connection: conn,
    });
    if (!tx.success || !tx.transactionId) throw new GroupDepositError(tx.error || 'Transfert impossible.');
    await conn.query(
      `INSERT INTO group_transactions (group_id, user_id, type, amount, currency, description, source_transaction_id, depositor_name, channel)
       VALUES ($1,$2,'contribution',$3,$4,$5,$6,$7,'transfer')`,
      [group.id, user.id, amount, currency, `Cotisation de ${name}${note ? ` — ${note}` : ''}`, tx.transactionId, name]);
    await conn.query('COMMIT');
    notifyAdmins(group.id, group.name, `${name} a versé ${amount} ${currency}.`);
    return { preview: false as const, group, amount, currency, reference: tx.reference, transactionId: tx.transactionId, newBalance: tx.senderNewBalance };
  } catch (e) {
    await conn.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally { conn.release(); }
}

/**
 * Dépôt par un agent sur un compte groupe, pour une personne (membre ou non, avec ou sans compte).
 * Le nom complet du déposant est obligatoire et consigné avec le nom de l'agent.
 */
export async function agentDepositToGroup(args: {
  agentId: number; groupWalletId: string; amount: unknown; currency: string; pin: string; depositorName: unknown; depositorPhone?: unknown;
}) {
  const amount = cleanAmount(args.amount);
  const currency = String(args.currency || '').toUpperCase();
  const depositor = cleanDepositorName(args.depositorName);
  const phone = String(args.depositorPhone ?? '').replace(/[^\d+]/g, '').slice(0, 16) || null;
  const group = await loadGroupFor(args.groupWalletId, currency);

  const p = await verifyUserPin(args.agentId, args.pin);
  if (!p.success) throw new GroupDepositError(p.error || 'Code PIN incorrect.', 401);

  await ensureGroupDepositColumns();
  const { rows: ar } = await db.query('SELECT * FROM users WHERE id=$1 LIMIT 1', [args.agentId]);
  if (!ar.length) throw new GroupDepositError('Agent introuvable.', 404);
  const agent = formatUser(ar[0]) as User;
  const agentName = String(ar[0].full_name || '').trim() || 'Agent';

  const conn = await db.getConnection();
  try {
    await conn.query('BEGIN');
    const tx = await createTransaction({
      user: agent, typeCode: 'GROUP_DEPOSIT', amount, currency,
      description: `Dépôt de ${depositor} dans le groupe ${group.name} (agent ${agentName})`,
      receiver_wallet_id: group.walletId,
      metadata: { groupId: group.id, depositor_name: depositor, depositor_phone: phone, agent_id: agent.id, channel: 'agent' }, connection: conn,
    });
    if (!tx.success || !tx.transactionId) throw new GroupDepositError(tx.error || 'Dépôt impossible.');
    await conn.query(
      `INSERT INTO group_transactions (group_id, user_id, type, amount, currency, description, source_transaction_id, depositor_name, depositor_phone, agent_id, channel)
       VALUES ($1,$2,'contribution',$3,$4,$5,$6,$7,$8,$2,'agent')`,
      [group.id, agent.id, amount, currency, `Dépôt de ${depositor} chez l’agent ${agentName}`, tx.transactionId, depositor, phone]);
    await conn.query('COMMIT');
    notifyAdmins(group.id, group.name, `${depositor} a déposé ${amount} ${currency} chez un agent.`);
    return { group, amount, currency, reference: tx.reference, transactionId: tx.transactionId, agentNewBalance: tx.senderNewBalance, depositor };
  } catch (e) {
    await conn.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally { conn.release(); }
}
