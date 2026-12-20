import { db } from '@/lib/db';
import { verifyUserPin } from '@/lib/actions/user.actions';
import { calculateTransactionFee } from '@/lib/actions/wallet.actions';
import { startWonyaPayment } from '@/lib/payments/wonya';
import { memberRole, resolveWalletId, GroupApiError } from '@/lib/groups-mobile';
import { sendEmail } from '@/services/email';

export interface PayoutInput {
  groupId: number;
  adminId: number;
  destination: 'wallet' | 'mobile_money';
  identifier?: string;      // ID wallet ou téléphone (destination wallet)
  phone?: string;           // numéro mobile money
  operator?: string;
  amount: number;
  note?: string;
  pin: string;
  requestId: string;
}

async function notify(userId: number, title: string, text: string, link: string) {
  try {
    await db.query("INSERT INTO notifications (user_id, title, description, type, link, is_read) VALUES ($1,$2,$3,'general',$4,FALSE)", [userId, title, text, link]);
    const u = (await db.query('SELECT email, full_name FROM users WHERE id=$1', [userId])).rows[0];
    if (u?.email) await sendEmail(u.email, title, 'general', { title, greeting: `Bonjour ${u.full_name || ''}`.trim(), message: text, signature: "L'équipe CashPay All" });
  } catch (e) { console.error('[group-payout] notify', e); }
}

const adjust = (op: '+' | '-') => `UPDATE wallets SET balances = jsonb_set(COALESCE(balances,'{}'::jsonb), ARRAY[$1::text],
  to_jsonb(COALESCE((balances->>$1)::numeric,0) ${op} $2::numeric)) WHERE id_wallet = $3`;

/** Décaissement réservé à l'administrateur : wallet CashPay ou Mobile Money. */
export async function groupPayout(i: PayoutInput) {
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(i.requestId)) throw new GroupApiError('Clé de requête invalide.');
  if (!Number.isFinite(i.amount) || i.amount <= 0 || i.amount > 1_000_000_000) throw new GroupApiError('Montant invalide.');
  i.amount = Math.round(i.amount * 100) / 100;
  if (!/^\d{4}$/.test(i.pin) || !(await verifyUserPin(i.adminId, i.pin)).success) throw new GroupApiError('Code PIN incorrect.', 403);
  if ((await memberRole(i.groupId, i.adminId)) !== 'admin') throw new GroupApiError('Seul un administrateur du groupe peut décaisser.', 403);

  const g = (await db.query('SELECT id, name, currency, group_wallet_id FROM groups WHERE id=$1', [i.groupId])).rows[0];
  if (!g) throw new GroupApiError('Groupe introuvable.', 404);
  const admin = (await db.query('SELECT * FROM users WHERE id=$1', [i.adminId])).rows[0];
  const cur: string = g.currency;
  const note = String(i.note || '').trim().slice(0, 120);

  // Une demande = un seul décaissement (clé d'idempotence).
  const claim = await db.query(
    `INSERT INTO group_payout_requests (request_id, group_id, admin_id, destination, amount, currency)
     VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (request_id) DO NOTHING RETURNING request_id`,
    [i.requestId, i.groupId, i.adminId, i.destination, i.amount, cur]);
  if (!claim.rows.length) throw new GroupApiError('Cette demande a déjà été traitée.', 409);
  // Un échec libère la clé (l'administrateur peut réessayer) ; un succès ou une attente la garde.
  const finish = (status: string) => (status === 'failed'
    ? db.query('DELETE FROM group_payout_requests WHERE request_id=$1', [i.requestId])
    : db.query('UPDATE group_payout_requests SET status=$2 WHERE request_id=$1', [i.requestId, status])).catch(() => {});

  try {
    if (i.destination === 'wallet') {
      const walletId = await resolveWalletId(String(i.identifier || ''));
      if (!walletId) throw new GroupApiError('Aucun compte trouvé avec cet identifiant ou ce numéro.', 404);
      const rcp = (await db.query('SELECT id, full_name, id_wallet FROM users WHERE id_wallet=$1', [walletId])).rows[0];
      if (!rcp) throw new GroupApiError('Destinataire introuvable.', 404);
      if (walletId === g.group_wallet_id) throw new GroupApiError('Le destinataire ne peut pas être le groupe lui-même.');

      const conn = await db.getConnection();
      try {
        await conn.query('BEGIN');
        const ids = [g.group_wallet_id, walletId].sort();
        await conn.query('SELECT id_wallet FROM wallets WHERE id_wallet = ANY($1::text[]) ORDER BY id_wallet FOR UPDATE', [ids]);
        const out = await conn.query(
          `${adjust('-')} AND COALESCE((balances->>$1)::numeric,0) >= $2::numeric RETURNING id_wallet`, [cur, i.amount, g.group_wallet_id]);
        if (!out.rows.length) throw new GroupApiError('Solde du groupe insuffisant.', 402);
        const inn = await conn.query(`${adjust('+')} RETURNING id_wallet`, [cur, i.amount, walletId]);
        if (!inn.rows.length) throw new GroupApiError('Portefeuille du destinataire introuvable.', 404);
        await conn.query(
          `INSERT INTO group_transactions (group_id, user_id, type, amount, currency, description, destination)
           VALUES ($1,$2,'payout',$3,$4,$5,$6)`,
          [i.groupId, i.adminId, i.amount, cur, note || `Décaissement vers ${rcp.full_name || walletId}`, walletId]);
        // Historique du destinataire (non bloquant si le schéma refuse)
        await conn.query('SAVEPOINT led');
        try {
          await conn.query(
            `INSERT INTO transactions (reference_code, type_code, status, amount, currency, fee, description, sender_id, receiver_id, sender_wallet_id, receiver_wallet_id, metadata)
             VALUES ($1,'TR','Completed',$2,$3,0,$4,$5,$6,$7,$8,$9::jsonb)`,
            [`GRP-${i.requestId}`, i.amount, cur, `Décaissement du groupe ${g.name}`, i.adminId, rcp.id, g.group_wallet_id, walletId,
              JSON.stringify({ kind: 'group_payout', groupId: i.groupId })]);
        } catch { await conn.query('ROLLBACK TO SAVEPOINT led'); }
        await conn.query('COMMIT');
      } catch (e) { try { await conn.query('ROLLBACK'); } catch {} throw e; } finally { conn.release(); }

      await finish('completed');
      const amt = `${i.amount.toLocaleString('fr-FR')} ${cur}`;
      await notify(rcp.id, 'Vous avez reçu un décaissement', `Le groupe « ${g.name} » vous a envoyé ${amt}${note ? ` (${note})` : ''}.`, `/groups/${i.groupId}`);
      return { success: true, status: 'Completed', message: `${amt} envoyés à ${rcp.full_name || walletId}.` };
    }

    // ---- Mobile Money (RDC, via Wonya) ----
    if (cur !== 'USD' && cur !== 'CDF') throw new GroupApiError('Mobile Money : seuls les groupes en USD ou CDF sont pris en charge.');
    const phone = String(i.phone || '').trim();
    if (!phone) throw new GroupApiError('Numéro Mobile Money requis.');
    const fee = await calculateTransactionFee(i.amount, cur, 'WD', admin.country, undefined, i.adminId);
    const total = Math.round((i.amount + fee) * 100) / 100;

    // Étape A : le groupe finance l'opération (montant + frais) via le compte de l'administrateur.
    const conn = await db.getConnection();
    try {
      await conn.query('BEGIN');
      await conn.query('SELECT id_wallet FROM wallets WHERE id_wallet = ANY($1::text[]) ORDER BY id_wallet FOR UPDATE', [[g.group_wallet_id, admin.id_wallet].sort()]);
      const out = await conn.query(
        `${adjust('-')} AND COALESCE((balances->>$1)::numeric,0) >= $2::numeric RETURNING id_wallet`, [cur, total, g.group_wallet_id]);
      if (!out.rows.length) throw new GroupApiError(`Solde du groupe insuffisant (montant + frais ${fee.toLocaleString('fr-FR')} ${cur}).`, 402);
      await conn.query(`${adjust('+')}`, [cur, total, admin.id_wallet]);
      await conn.query(
        `INSERT INTO group_transactions (group_id, user_id, type, amount, currency, description, destination)
         VALUES ($1,$2,'payout',$3,$4,$5,$6)`,
        [i.groupId, i.adminId, total, cur, note || 'Décaissement Mobile Money', phone]);
      await conn.query('COMMIT');
    } catch (e) { try { await conn.query('ROLLBACK'); } catch {} throw e; } finally { conn.release(); }

    // Étape B : retrait Mobile Money. En cas d'échec, les fonds retournent au groupe.
    const refund = async (why: string) => {
      const c = await db.getConnection();
      try {
        await c.query('BEGIN');
        await c.query('SELECT id_wallet FROM wallets WHERE id_wallet = ANY($1::text[]) ORDER BY id_wallet FOR UPDATE', [[g.group_wallet_id, admin.id_wallet].sort()]);
        const o = await c.query(`${adjust('-')} AND COALESCE((balances->>$1)::numeric,0) >= $2::numeric RETURNING id_wallet`, [cur, total, admin.id_wallet]);
        if (o.rows.length) {
          await c.query(`${adjust('+')}`, [cur, total, g.group_wallet_id]);
          await c.query(`INSERT INTO group_transactions (group_id, user_id, type, amount, currency, description, destination)
                         VALUES ($1,$2,'refund',$3,$4,$5,$6)`, [i.groupId, i.adminId, total, cur, `Remboursement : ${why}`, phone]);
        } else console.error('[group-payout] remboursement impossible', i.requestId);
        await c.query('COMMIT');
      } catch (e) { try { await c.query('ROLLBACK'); } catch {} console.error('[group-payout] refund', e); } finally { c.release(); }
    };

    let result: any;
    try {
      result = await startWonyaPayment({
        user: admin, type: 'B2C', typeCode: 'WD', amount: i.amount, currency: cur,
        phoneNumber: phone, operator: i.operator || 'mobile_money_rdc', requestId: `grp-${i.requestId}`.slice(0, 64),
        extraMetadata: { groupFunding: { groupWalletId: g.group_wallet_id, groupId: i.groupId } },
      });
    } catch (e) {
      console.error('[group-payout] wonya', e);
      await refund('service Mobile Money indisponible'); await finish('failed');
      throw new GroupApiError('Service Mobile Money indisponible. Le groupe n’a pas été débité.', 503);
    }
    if (!result?.success) {
      await refund('paiement refusé'); await finish('failed');
      throw new GroupApiError(result?.error || 'Paiement Mobile Money refusé. Le groupe n’a pas été débité.', 400);
    }
    await finish(result.status === 'Pending' ? 'pending' : 'completed');
    await notify(i.adminId, 'Décaissement Mobile Money',
      `${i.amount.toLocaleString('fr-FR')} ${cur} depuis le groupe « ${g.name} » vers ${phone} : ${result.status === 'Pending' ? 'en cours de traitement' : 'effectué'}.`, `/groups/${i.groupId}`);
    return { success: true, status: result.status || 'Pending',
      message: result.status === 'Pending' ? 'Décaissement en cours de traitement.' : 'Décaissement effectué.' };
  } catch (e) {
    if (!(e instanceof GroupApiError)) await finish('failed');
    else await finish('failed');
    throw e;
  }
}
