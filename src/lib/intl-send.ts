import { notifyStaffOfRequest } from '@/lib/staff-alerts';
import { notifyCustomer, ensureOriginColumns, isRejectCode, rejectContent, providerName, money, dateFr, originLabel, type OriginInfo } from '@/lib/intl-notify';
import { getProfileCompleteness, PROFILE_INCOMPLETE_MESSAGE } from '@/lib/profile-completeness';
import { db } from '@/lib/db';
import { pinMatches } from '@/lib/pin-check';
import crypto from 'crypto';
import { calculateTransactionFee } from '@/lib/actions/wallet.actions';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { countryToCode } from '@/lib/utils';
import { sendEmail } from '@/services/email';
import { ClaimError } from '@/lib/global-agent-claims';
import { countries as STATIC_COUNTRIES } from '@/lib/countries';
import { INTL_SEND_PROVIDERS, INTL_SEND_CURRENCIES } from '@/lib/intl-send-countries';

const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
const round2 = (n: number) => Math.round(n * 100) / 100;

let ready: Promise<void> | null = null;
/** Cree la table si elle est absente (additif, idempotent). */
export function ensureIntlSendTable(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      try {
        await db.query(`CREATE TABLE IF NOT EXISTS intl_send_requests (
          id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), provider TEXT NOT NULL,
          amount NUMERIC(20,2) NOT NULL, fee NUMERIC(20,2) NOT NULL DEFAULT 0, currency VARCHAR(10) NOT NULL,
          origin_country TEXT, origin_province TEXT, dest_country TEXT NOT NULL,
          receiver_name TEXT NOT NULL, receiver_id_type TEXT, receiver_id_number TEXT, receiver_phone TEXT,
          status TEXT NOT NULL DEFAULT 'pending', hold_reference TEXT, tracking_number TEXT, settlement_reference TEXT,
          agent_user_id INTEGER, rejection_reason TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), processed_at TIMESTAMPTZ)`);
        await db.query('CREATE INDEX IF NOT EXISTS idx_intl_send_user ON intl_send_requests(user_id, id DESC)').catch(() => {});
        await db.query('CREATE INDEX IF NOT EXISTS idx_intl_send_scope ON intl_send_requests(LOWER(TRIM(origin_province)), status)').catch(() => {});
      } catch (e) { console.error('[intl-send] schema', e); ready = null; }
    })();
  }
  return ready;
}

export async function requireUser() {
  const s = await getAuthenticatedUser();
  if (!s?.id) throw new ClaimError('Authentification requise.', 401);
  const { rows } = await db.query('SELECT id, full_name, email, country, province, id_wallet, status FROM users WHERE id=$1', [s.id]);
  const u = rows[0];
  if (!u) throw new ClaimError('Authentification requise.', 401);
  if (norm(u.status) !== 'active') throw new ClaimError('Compte inactif.', 403);
  return u;
}

let countryCache: { at: number; list: Array<{ code: string; name: string }> } | null = null;
/** Pays de destination : exactement ceux (et les noms officiels) de la table countries_list du serveur. */
export async function getSendCountries(): Promise<Array<{ code: string; name: string }>> {
  if (countryCache && Date.now() - countryCache.at < 5 * 60 * 1000) return countryCache.list;
  let list: Array<{ code: string; name: string }> = [];
  try {
    const { rows } = await db.query("SELECT code, name FROM countries_list WHERE status = 'Active' ORDER BY name ASC");
    list = rows.map((r: any) => ({ code: String(r.code).toUpperCase(), name: String(r.name) }));
  } catch (e) { console.error('[intl-send] countries_list', e); }
  if (!list.length) list = STATIC_COUNTRIES.map(c => ({ code: c.code.toUpperCase(), name: c.name }));
  countryCache = { at: Date.now(), list };
  return list;
}

export async function sendOptions() {
  return { providers: INTL_SEND_PROVIDERS, countries: await getSendCountries(), currencies: INTL_SEND_CURRENCIES };
}

async function balanceOf(userId: number, currency: string, conn: any = db) {
  const { rows } = await conn.query("SELECT COALESCE((balances->>$2)::numeric,0) AS b FROM wallets WHERE user_id=$1", [userId, currency]);
  return Number(rows[0]?.b ?? 0);
}

export async function quoteSend(user: any, amount: number, currency: string) {
  const cur = String(currency || '').toUpperCase();
  if (!INTL_SEND_CURRENCIES.includes(cur)) throw new ClaimError('Les envois se font uniquement en USD ou EUR.');
  if (!Number.isFinite(amount) || amount <= 0) throw new ClaimError('Montant invalide.');
  const fee = round2(await calculateTransactionFee(amount, cur, 'INTL_SEND', user.country, undefined, user.id));
  const balance = await balanceOf(user.id, cur);
  return { amount: round2(amount), currency: cur, fee, total: round2(amount + fee), balance, canSend: balance >= round2(amount + fee) };
}

async function checkPin(userId: number, pin: string) {
  if (!/^\d{4}$/.test(String(pin || ''))) throw new ClaimError('Saisissez votre PIN à 4 chiffres.');
  const { rows } = await db.query('SELECT pin_hash FROM users WHERE id=$1', [userId]);
  if (!rows[0]?.pin_hash || !(await pinMatches(rows[0].pin_hash, pin))) throw new ClaimError('PIN incorrect.', 403);
}

async function notify(userId: number, title: string, description: string, email?: string | null, name?: string) {
  try { await db.query("INSERT INTO notifications(user_id,title,description,type,link,is_read) VALUES($1,$2,$3,'general','/receive',FALSE)", [userId, title, description]); } catch (e) { console.error('[intl-send] notif', e); }
  if (email) {
    try { await sendEmail(email, title, 'general', { title, greeting: `Bonjour ${name || ''}`.trim(), message: description, signature: 'L’équipe CashPay All' }); }
    catch (e) { console.error('[intl-send] email', e); }
  }
}

const mapRow = (r: any) => ({
  id: Number(r.id), provider: r.provider, amount: Number(r.amount), fee: Number(r.fee), total: round2(Number(r.amount) + Number(r.fee)),
  currency: r.currency, originCountry: r.origin_country, originProvince: r.origin_province, destCountry: r.dest_country,
  receiverName: r.receiver_name, receiverIdType: r.receiver_id_type, receiverIdNumber: r.receiver_id_number, receiverPhone: r.receiver_phone,
  status: r.status, trackingNumber: r.tracking_number, reference: r.settlement_reference || r.hold_reference,
  rejectionReason: r.rejection_reason, createdAt: r.created_at, processedAt: r.processed_at,
  senderName: r.sender_name ?? undefined, senderPhone: r.sender_phone ?? undefined, senderWallet: r.sender_wallet ?? undefined,
  senderIdType: r.sender_id_type ?? undefined, senderIdNumber: r.sender_id_number ?? undefined,
});

export interface CreateSendInput {
  provider: string; amount: number; currency: string; destCountry: string; receiverName: string;
  receiverIdType?: string; receiverIdNumber?: string; receiverPhone?: string; pin: string;
}

/** Debite immédiatement (montant + frais) et met la demande en attente chez l'agent global de la province. */
export async function createSendRequest(user: any, input: CreateSendInput, origin?: OriginInfo) {
  await ensureIntlSendTable();
  await ensureOriginColumns();
  { const pc = await getProfileCompleteness(Number(user.id)); if (!pc.complete) throw new ClaimError('PROFILE_INCOMPLETE: ' + PROFILE_INCOMPLETE_MESSAGE); }
  await checkPin(user.id, input.pin);
  const provider = String(input.provider || '').toLowerCase();
  if (!INTL_SEND_PROVIDERS.some(p => p.code === provider)) throw new ClaimError('Service d’envoi invalide.');
  const dest = (await getSendCountries()).find(c => c.code === String(input.destCountry || '').toUpperCase());
  if (!dest) throw new ClaimError('Choisissez le pays de destination.');
  const receiverName = String(input.receiverName || '').trim().replace(/\s+/g, ' ');
  if (receiverName.length < 5 || !receiverName.includes(' ')) throw new ClaimError('Saisissez le nom complet du bénéficiaire (nom et prénom, comme sur sa pièce d’identité).');
  if (!String(user.province || '').trim()) throw new ClaimError('Renseignez votre province dans votre profil avant d’envoyer de l’argent.');
  const q = await quoteSend(user, Number(input.amount), input.currency);

  const conn = await db.getConnection();
  let id = 0; let ref = '';
  try {
    await conn.query('BEGIN');
    await conn.query('SELECT user_id FROM wallets WHERE user_id=$1 FOR UPDATE', [user.id]);
    const debit = await conn.query(
      `UPDATE wallets SET balances = jsonb_set(COALESCE(balances,'{}'::jsonb), ARRAY[$2::text],
         to_jsonb(COALESCE((balances->>$2)::numeric,0) - $3::numeric))
       WHERE user_id=$1 AND COALESCE((balances->>$2)::numeric,0) >= $3::numeric RETURNING user_id`,
      [user.id, q.currency, q.total]);
    if (!debit.rows.length) throw new ClaimError(`Solde insuffisant en ${q.currency}. Il faut ${q.total.toFixed(2)} ${q.currency} (frais inclus).`, 402);
    ref = `SND${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    await conn.query(
      `INSERT INTO transactions (reference_code, type_code, status, amount, currency, fee, description, sender_id, sender_wallet_id, metadata)
       VALUES ($1,'INTL_SEND','Pending',$2,$3,$4,$5,$6,$7,$8::jsonb)`,
      [ref, q.amount, q.currency, q.fee, `Envoi ${provider.replace('_', ' ')} vers ${dest.name}`, user.id, user.id_wallet,
        JSON.stringify({ provider, destCountry: dest.code, receiverName })]);
    const ins = await conn.query(
      `INSERT INTO intl_send_requests (user_id, provider, amount, fee, currency, origin_country, origin_province, dest_country,
         receiver_name, receiver_id_type, receiver_id_number, receiver_phone, hold_reference, origin_info)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb) RETURNING id`,
      [user.id, provider, q.amount, q.fee, q.currency, user.country, user.province, dest.name, receiverName,
        String(input.receiverIdType || '').slice(0, 40) || null, String(input.receiverIdNumber || '').slice(0, 60) || null,
        String(input.receiverPhone || '').slice(0, 30) || null, ref, origin ? JSON.stringify(origin) : null]);
    id = Number(ins.rows[0].id);
    await conn.query('COMMIT');
  } catch (e) { try { await conn.query('ROLLBACK'); } catch {} throw e; }
  finally { conn.release(); }

  const label = INTL_SEND_PROVIDERS.find(p => p.code === provider)!.name;
  void notifyStaffOfRequest({ kind: 'intl_send', country: String((user as any).country || ''), requesterId: Number(user.id), reference: ref,
    summary: `${label} : envoi de ${money(q.amount, q.currency)} vers ${dest.name}, bénéficiaire ${receiverName}.`,
    lines: [['Service', label], ['Montant', money(q.amount, q.currency)], ['Destination', dest.name], ['Bénéficiaire', String(receiverName)], ['Client', String((user as any).full_name || '')], ['Province', String(user.province || '')]] });
  await notifyCustomer(user.id, {
    subject: `Demande d’envoi ${label} reçue — Réf. ${ref}`,
    inApp: `Votre envoi de ${money(q.amount, q.currency)} via ${label} vers ${dest.name} (bénéficiaire : ${receiverName}) a été débité (frais ${money(q.fee, q.currency)}) et transmis à l’agent de votre province. Réf. ${ref}.`,
    sms: `CashPay: votre demande d'envoi ${label} de ${money(q.amount, q.currency)} vers ${dest.name} est en cours de traitement. Ref ${ref}.`,
    mail: {
      title: 'Demande d’envoi reçue', statusLabel: 'En cours de traitement', tone: 'info', provider,
      greeting: `Bonjour ${user.full_name || ''},`.replace(' ,', ','),
      intro: `Nous avons bien reçu votre demande d’envoi d’argent via ${label}. Elle a été transmise à l’agent habilité de votre province pour exécution.`,
      rows: [['Service', label], ['Pays de destination', dest.name], ['Bénéficiaire', receiverName], ['Montant à envoyer', money(q.amount, q.currency)], ['Frais', money(q.fee, q.currency)], ['Total débité', money(q.total, q.currency)], ['Référence CashPay', ref], ['Date', dateFr()]],
      note: 'Vous recevrez le numéro de suivi (MTCN) et votre reçu dès que l’envoi sera exécuté. En cas de refus, le montant et les frais vous sont intégralement restitués.',
      origin,
    },
  });
  return { success: true, id, reference: ref, amount: q.amount, fee: q.fee, total: q.total, currency: q.currency };
}

export async function listMySends(userId: number) {
  await ensureIntlSendTable();
  const { rows } = await db.query(`SELECT s.*, u.full_name AS sender_name, u.phone AS sender_phone, u.id_wallet AS sender_wallet FROM intl_send_requests s JOIN users u ON u.id=s.user_id WHERE s.user_id=$1 ORDER BY s.id DESC LIMIT 100`, [userId]);
  return rows.map(mapRow);
}

function scopeSql(agent: any) {
  const code = countryToCode(agent.country) || agent.country;
  return {
    // province nulle = toute la juridiction (superviseur) ; anyCountry = administrateur.
    sql: `($1::text IS NULL OR LOWER(TRIM(s.origin_province)) = $1) AND ($3::boolean OR LOWER(TRIM(s.origin_country)) = ANY($2::text[]))`,
    values: [agent.province ? norm(agent.province) : null, [...new Set([agent.country, code].filter(Boolean).map(norm))], Boolean(agent.anyCountry)],
  };
}

/** Demandes d'envoi de la province de l'agent global, avec l'identité de l'expéditeur. */
export async function listSendsForAgent(agent: any, status: string) {
  await ensureIntlSendTable();
  const sc = scopeSql(agent);
  const st = ['pending', 'approved', 'rejected'].includes(status) ? status : 'pending';
  const { rows } = await db.query(
    `SELECT s.*, u.full_name AS sender_name, u.phone AS sender_phone, u.id_wallet AS sender_wallet,
            d.id_type AS sender_id_type, d.id_number AS sender_id_number
       FROM intl_send_requests s JOIN users u ON u.id = s.user_id
       LEFT JOIN LATERAL (SELECT id_type, id_number FROM user_documents WHERE user_id = s.user_id ORDER BY id DESC LIMIT 1) d ON TRUE
      WHERE ${sc.sql} AND s.status = $4 ORDER BY s.id DESC LIMIT 200`, [...sc.values, st]);
  return rows.map(mapRow);
}

export async function approveSend(agent: any, id: number, pin: string, trackingNumber: string) {
  await ensureIntlSendTable();
  await checkPin(agent.id, pin);
  const track = String(trackingNumber || '').trim().replace(/\s+/g, '');
  if (!/^[A-Za-z0-9-]{6,20}$/.test(track)) throw new ClaimError('Saisissez le numéro de suivi (MTCN / référence) remis par le service d’envoi.');
  const conn = await db.getConnection();
  let s: any; let ref = '';
  try {
    await conn.query('BEGIN');
    const sc = scopeSql(agent);
    const { rows } = await conn.query(
      `SELECT s.*, u.email AS owner_email, u.full_name AS owner_name FROM intl_send_requests s JOIN users u ON u.id=s.user_id
        WHERE s.id=$4 AND ${sc.sql} FOR UPDATE OF s`, [...sc.values, id]);
    s = rows[0];
    if (!s) throw new ClaimError('Demande introuvable ou hors de votre province.', 404);
    if (Number(s.user_id) === Number(agent.id)) throw new ClaimError('Vous ne pouvez pas traiter votre propre envoi.', 403);
    if (String(s.status).toLowerCase() !== 'pending') throw new ClaimError(`Cette demande n’est plus en attente (statut actuel : ${s.status}).`, 409);
    await conn.query('SELECT user_id FROM wallets WHERE user_id=$1 FOR UPDATE', [agent.id]);
    const credit = await conn.query(
      `UPDATE wallets SET balances = jsonb_set(COALESCE(balances,'{}'::jsonb), ARRAY[$2::text],
         to_jsonb(COALESCE((balances->>$2)::numeric,0) + $3::numeric)) WHERE user_id=$1 RETURNING user_id`,
      [agent.id, s.currency, Number(s.amount)]);
    if (!credit.rows.length) throw new ClaimError('Votre portefeuille est introuvable.', 409);
    ref = s.hold_reference;
    await conn.query(
      `UPDATE transactions SET status='Completed', receiver_id=$2, receiver_wallet_id=$3 WHERE reference_code=$1`, [ref, agent.id, agent.id_wallet]);
    await conn.query(
      `UPDATE intl_send_requests SET status='approved', tracking_number=$2, agent_user_id=$3, processed_at=NOW(), settlement_reference=$4 WHERE id=$1`,
      [id, track, agent.id, ref]);
    await conn.query('COMMIT');
  } catch (e) { try { await conn.query('ROLLBACK'); } catch {} throw e; }
  finally { conn.release(); }
  const label = INTL_SEND_PROVIDERS.find(p => p.code === s.provider)?.name || s.provider;
  await notifyCustomer(s.user_id, {
    subject: `Envoi ${label} effectué — N° de suivi ${track}`,
    inApp: `Votre envoi de ${money(Number(s.amount), s.currency)} via ${label} vers ${s.dest_country} est effectué. Numéro de suivi (MTCN) : ${track}. Bénéficiaire : ${s.receiver_name}. Téléchargez le reçu dans l’application et transmettez-le au bénéficiaire.`,
    sms: `CashPay: envoi ${label} effectue. Montant ${money(Number(s.amount), s.currency)} vers ${s.dest_country}. N° de suivi (MTCN): ${track}. Beneficiaire: ${s.receiver_name}.`,
    mail: {
      title: 'Votre envoi a été effectué', statusLabel: 'Envoi exécuté', tone: 'success', provider: s.provider,
      greeting: `Bonjour ${s.owner_name || ''},`.replace(' ,', ','),
      intro: `Bonne nouvelle : votre envoi d’argent via ${label} a été exécuté. Voici le détail complet, qui vous sert de reçu.`,
      rows: [['Service', label], ['Numéro de suivi (MTCN / référence)', track], ['Pays de destination', s.dest_country], ['Bénéficiaire', s.receiver_name], ['Pièce du bénéficiaire', [s.receiver_id_type, s.receiver_id_number].filter(Boolean).join(' — ')], ['Téléphone du bénéficiaire', s.receiver_phone || ''], ['Montant envoyé', money(Number(s.amount), s.currency)], ['Frais', money(Number(s.fee), s.currency)], ['Total débité', money(Number(s.amount) + Number(s.fee), s.currency)], ['Référence CashPay', ref], ['Date de traitement', dateFr()], ['Statut', 'Exécuté']],
      note: `Communiquez le numéro de suivi ${track} au bénéficiaire. Il pourra retirer les fonds dans une agence ${label} en présentant une pièce d’identité au nom indiqué ci-dessus. Votre reçu PDF est aussi disponible dans l’application CashPay (Envoi d’argent).`,
      origin: s.origin_info,
    },
  });
  await notify(agent.id, 'Envoi traité', `Envoi #${id} traité : ${Number(s.amount).toFixed(2)} ${s.currency} crédités sur votre compte agent global. Réf. ${ref}.`, agent.email, agent.full_name);
  return { success: true, trackingNumber: track, reference: ref };
}

/** Rejet : l'expéditeur est recrédité (montant + frais). */
export async function rejectSend(agent: any, id: number, pin: string, reason: string) {
  await ensureIntlSendTable();
  await checkPin(agent.id, pin);
  const code = isRejectCode(reason) ? reason : null;
  const legacy = String(reason || '').trim().slice(0, 300);
  if (!code && legacy.length < 3) throw new ClaimError('Choisissez le motif du rejet.');
  const conn = await db.getConnection();
  let s: any; let why = legacy;
  try {
    await conn.query('BEGIN');
    const sc = scopeSql(agent);
    const { rows } = await conn.query(
      `SELECT s.*, u.email AS owner_email, u.full_name AS owner_name FROM intl_send_requests s JOIN users u ON u.id=s.user_id
        WHERE s.id=$4 AND ${sc.sql} FOR UPDATE OF s`, [...sc.values, id]);
    s = rows[0];
    if (!s) throw new ClaimError('Demande introuvable ou hors de votre province.', 404);
    if (String(s.status).toLowerCase() !== 'pending') throw new ClaimError(`Cette demande n’est plus en attente (statut actuel : ${s.status}).`, 409);
    if (code) why = rejectContent(code, 'send', s.provider).label;
    await conn.query('SELECT user_id FROM wallets WHERE user_id=$1 FOR UPDATE', [s.user_id]);
    const total = Number(s.amount) + Number(s.fee);
    await conn.query(
      `UPDATE wallets SET balances = jsonb_set(COALESCE(balances,'{}'::jsonb), ARRAY[$2::text],
         to_jsonb(COALESCE((balances->>$2)::numeric,0) + $3::numeric)) WHERE user_id=$1`, [s.user_id, s.currency, total]);
    await conn.query("UPDATE transactions SET status='Failed' WHERE reference_code=$1", [s.hold_reference]);
    await conn.query(
      `UPDATE intl_send_requests SET status='rejected', rejection_reason=$2, agent_user_id=$3, processed_at=NOW() WHERE id=$1`, [id, why, agent.id]);
    await conn.query('COMMIT');
  } catch (e) { try { await conn.query('ROLLBACK'); } catch {} throw e; }
  finally { conn.release(); }
  const rl = providerName(s.provider);
  const detail = code ? rejectContent(code, 'send', s.provider).message : `Motif : ${why}.`;
  const back = Number(s.amount) + Number(s.fee);
  await notifyCustomer(s.user_id, {
    subject: `Envoi ${rl} non exécuté — ${why}`,
    inApp: `Votre envoi de ${money(Number(s.amount), s.currency)} vers ${s.dest_country} a été rejeté : ${why}. Le montant et les frais (${money(back, s.currency)}) ont été recrédités sur votre compte.`,
    sms: `CashPay: votre envoi ${rl} de ${money(Number(s.amount), s.currency)} n'a pas pu etre execute (${why}). ${money(back, s.currency)} ont ete recredites sur votre compte.`,
    mail: {
      title: 'Votre envoi n’a pas pu être exécuté', statusLabel: 'Demande rejetée', tone: 'danger', provider: s.provider,
      greeting: `Bonjour ${s.owner_name || ''},`.replace(' ,', ','),
      intro: `Nous sommes au regret de vous informer que votre demande d’envoi d’argent via ${rl} n’a pas pu être exécutée.`,
      rows: [['Motif', why], ['Service', rl], ['Pays de destination', s.dest_country], ['Bénéficiaire', s.receiver_name], ['Montant demandé', money(Number(s.amount), s.currency)], ['Montant restitué (frais inclus)', money(back, s.currency)], ['Référence CashPay', s.hold_reference], ['Date', dateFr()]],
      note: `${detail} Le montant et les frais ont été intégralement recrédités sur votre compte CashPay. Vous pouvez soumettre une nouvelle demande à tout moment.`,
      origin: s.origin_info,
    },
  });
  return { success: true };
}


/** Vue administrateur : toutes les demandes d'envoi (tous pays), filtrées par statut. */
export async function listSendsForAdmin(status: string, page = 0) {
  await ensureIntlSendTable();
  const st = ({ active: 'approved', cancelled: 'rejected' } as Record<string, string>)[status] || (['pending', 'approved', 'rejected', 'all'].includes(status) ? status : 'pending');
  const { rows } = await db.query(
    `SELECT s.*, u.full_name, u.phone AS sender_phone, u.id_wallet FROM intl_send_requests s JOIN users u ON u.id = s.user_id
      WHERE ($1='all' OR s.status=$1) ORDER BY s.id DESC LIMIT 51 OFFSET $2`, [st, Math.max(0, page) * 50]);
  return rows;
}

/** Contexte « agent » d'un administrateur général : aucune restriction de pays ni de province. */
export function adminAsAgent(u: any) {
  return { id: u.id, id_wallet: u.id_wallet, full_name: u.full_name, email: u.email, country: u.country, province: null, anyCountry: true };
}
