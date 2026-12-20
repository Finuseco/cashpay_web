import { db } from '@/lib/db';
import { ensureGroupDepositColumns } from '@/lib/group-deposits';

export class GroupApiError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

export async function memberRole(groupId: number, userId: number): Promise<string | null> {
  const { rows } = await db.query(
    "SELECT role FROM group_members WHERE group_id=$1 AND user_id=$2 AND status='active'", [groupId, userId]);
  return rows[0]?.role ?? null;
}

export async function listMyGroups(userId: number) {
  const { rows } = await db.query(
    `SELECT g.id, g.name, g.description, g.photo_url, g.currency, g.group_wallet_id, g.created_at, gm.role,
            (SELECT COUNT(*) FROM group_members x WHERE x.group_id=g.id AND x.status='active') AS member_count,
            COALESCE((w.balances->>g.currency)::numeric, 0) AS balance
       FROM groups g JOIN group_members gm ON gm.group_id=g.id AND gm.user_id=$1 AND gm.status='active'
       LEFT JOIN wallets w ON w.id_wallet=g.group_wallet_id
      ORDER BY g.created_at DESC LIMIT 100`, [userId]);
  return rows.map(r => ({
    id: Number(r.id), name: r.name, description: r.description, photoUrl: r.photo_url, currency: r.currency,
    walletId: r.group_wallet_id, role: r.role, memberCount: Number(r.member_count), balance: Number(r.balance),
    createdAt: r.created_at,
  }));
}

export async function groupDetail(groupId: number, userId: number) {
  const role = await memberRole(groupId, userId);
  if (!role) throw new GroupApiError('Groupe introuvable ou vous n’en êtes pas membre.', 404);
  const g = (await db.query(
    `SELECT g.id, g.name, g.description, g.photo_url, g.currency, g.group_wallet_id, g.created_at,
            COALESCE((w.balances->>g.currency)::numeric, 0) AS balance
       FROM groups g LEFT JOIN wallets w ON w.id_wallet=g.group_wallet_id WHERE g.id=$1`, [groupId])).rows[0];
  const members = (await db.query(
    `SELECT u.id, u.full_name, u.profile_photo, u.phone, u.id_wallet, gm.role
       FROM group_members gm JOIN users u ON u.id=gm.user_id
      WHERE gm.group_id=$1 AND gm.status='active' ORDER BY gm.role, u.full_name`, [groupId])).rows;
  await ensureGroupDepositColumns();
  const txs = (await db.query(
    `SELECT gt.id, gt.type, gt.amount, gt.currency, gt.description, gt.created_at, COALESCE(gt.depositor_name, u.full_name) AS user_name
       FROM group_transactions gt LEFT JOIN users u ON u.id=gt.user_id
      WHERE gt.group_id=$1 ORDER BY gt.created_at DESC LIMIT 100`, [groupId])).rows;
  const contributions = (await db.query(
    `SELECT COALESCE(CASE WHEN gt.depositor_name IS NULL THEN gt.user_id END, 0) AS id,
            COALESCE(gt.depositor_name, u.full_name) AS full_name, COALESCE(SUM(gt.amount),0) AS total
       FROM group_transactions gt LEFT JOIN users u ON u.id=gt.user_id
      WHERE gt.group_id=$1 AND gt.type='contribution'
      GROUP BY 1, 2 ORDER BY total DESC LIMIT 100`, [groupId])).rows;
  return {
    id: Number(g.id), name: g.name, description: g.description, photoUrl: g.photo_url, currency: g.currency,
    walletId: g.group_wallet_id, balance: Number(g.balance), createdAt: g.created_at, myRole: role,
    members: members.map(m => ({ id: Number(m.id), fullName: m.full_name, photo: m.profile_photo, role: m.role,
      ...(role === 'admin' ? { walletId: m.id_wallet } : {}) })),
    transactions: txs.map(t => ({
      id: Number(t.id), type: t.type, amount: Number(t.amount), currency: t.currency,
      description: t.description, createdAt: t.created_at, userName: t.user_name,
    })),
    contributions: contributions.map(c => ({ userId: Number(c.id), fullName: c.full_name, total: Number(c.total) })),
  };
}

/** Retrouve l'ID wallet d'un membre à partir d'un ID wallet ou d'un numéro de téléphone. */
export async function resolveWalletId(identifier: string): Promise<string | null> {
  const raw = String(identifier || '').trim();
  if (!raw || raw.length > 40) return null;
  const byWallet = await db.query('SELECT id_wallet FROM users WHERE UPPER(id_wallet)=UPPER($1) LIMIT 1', [raw]);
  if (byWallet.rows[0]) return byWallet.rows[0].id_wallet;
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 8) {
    const tail = digits.slice(-9);
    const byPhone = await db.query(
      "SELECT id_wallet FROM users WHERE regexp_replace(COALESCE(phone,''),'\\D','','g') LIKE $1 LIMIT 2", [`%${tail}`]);
    if (byPhone.rows.length === 1) return byPhone.rows[0].id_wallet;
  }
  return null;
}
