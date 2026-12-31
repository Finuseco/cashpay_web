import { db } from '@/lib/db';
import { sendEmail } from '@/services/email';
import { notifyCustomer } from '@/lib/intl-notify';

let ready: Promise<void> | null = null;
/** Crée les tables au besoin et reconnaît d'office les organisateurs qui ont déjà publié des événements. */
export function ensureEventSchema(): Promise<void> {
  if (!ready) ready = (async () => {
    await db.query(`CREATE TABLE IF NOT EXISTS event_organizers (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL UNIQUE,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      organization_name VARCHAR(160),
      activity VARCHAR(160),
      phone VARCHAR(40),
      description TEXT,
      reject_reason TEXT,
      reviewed_by INT,
      reviewed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS event_promotions (
      id SERIAL PRIMARY KEY,
      event_id INT NOT NULL,
      user_id INT NOT NULL,
      recipients INT NOT NULL DEFAULT 0,
      sent INT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await db.query(`INSERT INTO event_organizers (user_id, status, organization_name, reviewed_at)
      SELECT DISTINCT e.owner_user_id, 'approved', 'Organisateur existant', NOW() FROM events e
      ON CONFLICT (user_id) DO NOTHING`);
  })().catch(e => { ready = null; throw e; });
  return ready;
}

export async function organizerStatus(userId: number) {
  await ensureEventSchema();
  const { rows } = await db.query('SELECT * FROM event_organizers WHERE user_id=$1', [userId]);
  const r = rows[0];
  return r ? { status: r.status as 'pending' | 'approved' | 'rejected', organizationName: r.organization_name, activity: r.activity, phone: r.phone, description: r.description, rejectReason: r.reject_reason, createdAt: r.created_at } : { status: 'none' as const };
}

export async function isApprovedOrganizer(user: { id: number; role?: string }) {
  if (user.role === 'Admin') return true;
  const s = await organizerStatus(user.id);
  return s.status === 'approved';
}

export async function requestOrganizer(userId: number, b: { organizationName?: string; activity?: string; phone?: string; description?: string }) {
  await ensureEventSchema();
  const name = String(b.organizationName || '').trim().slice(0, 160);
  const description = String(b.description || '').trim().slice(0, 1500);
  if (name.length < 2) throw new Error('Indiquez le nom de votre organisation ou votre nom d’organisateur.');
  if (description.length < 20) throw new Error('Décrivez en quelques phrases les événements que vous souhaitez organiser.');
  const cur = await organizerStatus(userId);
  if (cur.status === 'approved') throw new Error('Votre espace organisateur est déjà actif.');
  if (cur.status === 'pending') throw new Error('Votre demande est déjà en cours d’examen.');
  await db.query(`INSERT INTO event_organizers (user_id, status, organization_name, activity, phone, description)
    VALUES ($1,'pending',$2,$3,$4,$5)
    ON CONFLICT (user_id) DO UPDATE SET status='pending', organization_name=$2, activity=$3, phone=$4, description=$5, reject_reason=NULL, reviewed_at=NULL, created_at=NOW()`,
    [userId, name, String(b.activity || '').slice(0, 160) || null, String(b.phone || '').slice(0, 40) || null, description]);
}

export async function listOrganizerRequests(status: string) {
  await ensureEventSchema();
  const { rows } = await db.query(`SELECT o.id, o.user_id AS "userId", o.status, o.organization_name AS "organizationName", o.activity, o.phone, o.description,
      o.reject_reason AS "rejectReason", o.created_at AS "createdAt", u.full_name AS "fullName", u.email, u.country,
      (SELECT COUNT(*)::int FROM events e WHERE e.owner_user_id=o.user_id) AS events
    FROM event_organizers o JOIN users u ON u.id=o.user_id WHERE o.status=$1 ORDER BY o.created_at DESC LIMIT 100`, [status]);
  return rows;
}

export async function decideOrganizer(adminId: number, id: number, action: 'approve' | 'reject', reason?: string) {
  await ensureEventSchema();
  const status = action === 'approve' ? 'approved' : 'rejected';
  const { rows } = await db.query(`UPDATE event_organizers SET status=$1, reviewed_by=$2, reviewed_at=NOW(), reject_reason=$3 WHERE id=$4 RETURNING user_id`,
    [status, adminId, action === 'reject' ? (String(reason || '').trim() || 'Votre demande ne remplit pas les conditions actuelles.') : null, id]);
  if (!rows[0]) throw new Error('Demande introuvable.');
  const { rows: u } = await db.query('SELECT full_name, first_name FROM users WHERE id=$1', [rows[0].user_id]);
  const ok = action === 'approve';
  const subject = ok ? 'Espace organisateur activé' : 'Demande organisateur non retenue';
  const text = ok
    ? 'Votre espace organisateur de billetterie est activé. Vous pouvez publier vos événements, vendre des billets, valider les entrées et promouvoir vos événements.'
    : `Votre demande d’espace organisateur n’a pas été retenue. ${String(reason || '').trim()}`.trim();
  await notifyCustomer(rows[0].user_id, {
    subject, inApp: text, sms: `CashPay All : ${subject}. ${text}`.slice(0, 300), link: '/events',
    mail: { title: subject, statusLabel: ok ? 'Activé' : 'Non retenu', tone: ok ? 'success' : 'danger', greeting: `Bonjour ${u[0]?.first_name || u[0]?.full_name || ''},`, intro: text, heroTitle: 'Billetterie CashPay All' } as any,
  }).catch(e => console.error('[event organizer notify]', e));
}

const esc = (s: string) => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
const base = () => (process.env.NEXT_PUBLIC_APP_URL || 'https://app.cashpay-all.com').replace(/\/$/, '');
/** Date seule (AAAA-MM-JJ) sans décalage de fuseau : pg renvoie les colonnes DATE à minuit local. */
export const dateOnly = (v: any): string => v instanceof Date ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}` : String(v || '').slice(0, 10);
export const absoluteImage = (p?: string | null) => !p ? null : /^https?:/i.test(p) ? p : `${base()}${p.startsWith('/') ? '' : '/'}${p}`;

export function promoHtml(e: { id: number; name: string; description: string; date: Date; time?: string; location?: string; image?: string | null; organizer: string; from?: number | null; currency: string }) {
  const when = `${new Date(e.date).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Kinshasa' })}${e.time ? ' à ' + String(e.time).slice(0, 5) : ''}`;
  const price = e.from == null ? '' : e.from === 0 ? 'Entrée gratuite' : `À partir de ${Number(e.from).toLocaleString('fr-FR')} ${esc(e.currency)}`;
  return `<div style="background:#f4f1f9;padding:24px 0;font-family:Arial,Helvetica,sans-serif"><table align="center" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:16px;overflow:hidden">
  ${e.image ? `<tr><td><img src="${esc(e.image)}" alt="" width="600" style="display:block;width:100%;height:auto"></td></tr>` : ''}
  <tr><td style="padding:28px 32px"><div style="color:#7a22d4;font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase">Billetterie CashPay All</div>
  <h1 style="margin:8px 0 12px;color:#190a28;font-size:26px;line-height:1.2">${esc(e.name)}</h1>
  <p style="margin:0 0 6px;color:#3b2a4d;font-size:15px"><b>Quand :</b> ${esc(when)}</p>
  ${e.location ? `<p style="margin:0 0 6px;color:#3b2a4d;font-size:15px"><b>Où :</b> ${esc(e.location)}</p>` : ''}
  <p style="margin:0 0 16px;color:#3b2a4d;font-size:15px"><b>Organisé par :</b> ${esc(e.organizer)}</p>
  <p style="margin:0 0 20px;color:#52446a;font-size:15px;line-height:1.6">${esc(e.description).slice(0, 600).replace(/\n/g, '<br>')}</p>
  ${price ? `<p style="margin:0 0 20px;color:#190a28;font-size:18px;font-weight:700">${esc(price)}</p>` : ''}
  <a href="${base()}/events/${e.id}" style="display:inline-block;background:#7a22d4;color:#fff;text-decoration:none;font-weight:700;padding:14px 28px;border-radius:10px">Réserver mon billet</a></td></tr>
  <tr><td style="padding:16px 32px;background:#faf7fd;color:#8b7a9b;font-size:12px">Vous recevez ce message car vous avez un compte CashPay All. Paiement sécurisé depuis votre portefeuille.</td></tr></table></div>`;
}

/** Envoi en lot, sans bloquer la réponse : 10 messages à la fois. */
export async function sendPromotion(eventId: number, userId: number) {
  await ensureEventSchema();
  const { rows: ev } = await db.query(`SELECT e.*, u.full_name AS organizer, (SELECT MIN(price) FROM event_ticket_types WHERE event_id=e.id) AS min_price FROM events e JOIN users u ON u.id=e.owner_user_id WHERE e.id=$1 AND e.owner_user_id=$2 AND e.status='active'`, [eventId, userId]);
  if (!ev[0]) throw new Error('Événement introuvable.');
  const last = await db.query(`SELECT 1 FROM event_promotions WHERE event_id=$1 AND created_at > NOW() - INTERVAL '3 days' LIMIT 1`, [eventId]);
  if (last.rows[0]) throw new Error('Cet événement a déjà été promu par e-mail ces 3 derniers jours.');
  const { rows: users } = await db.query(`SELECT email FROM users WHERE email IS NOT NULL AND email <> '' AND LOWER(status::text)='active'`);
  const e = ev[0];
  const html = promoHtml({ id: e.id, name: e.name, description: e.description || '', date: e.event_date, time: e.event_time, location: e.location, image: absoluteImage(e.image_url), organizer: e.organizer, from: e.min_price == null ? null : Number(e.min_price), currency: e.currency || 'USD' });
  const { rows: p } = await db.query('INSERT INTO event_promotions (event_id, user_id, recipients) VALUES ($1,$2,$3) RETURNING id', [eventId, userId, users.length]);
  (async () => {
    let sent = 0;
    for (let i = 0; i < users.length; i += 10) {
      await Promise.all(users.slice(i, i + 10).map((u: any) => sendEmail(u.email, `${e.name} — billets disponibles`, 'raw', { html }).then(r => { if (r.success) sent++; }).catch(() => {})));
      await db.query('UPDATE event_promotions SET sent=$1 WHERE id=$2', [sent, p[0].id]).catch(() => {});
    }
  })().catch(err => console.error('[event promo]', err));
  return { recipients: users.length };
}

/** Événements à venir pour le fil de l'application : requête directe, tolérante (casse du statut, fuseau de Kinshasa), erreurs journalisées. */
export async function listFeedEvents(limit: number) {
  const { rows } = await db.query(`
    SELECT e.id, e.name, e.description, e.event_date, e.event_time, e.location, e.currency, e.image_url, e.event_type, e.onchat_meeting_id,
           u.full_name AS "organizerName"
    FROM events e JOIN users u ON u.id = e.owner_user_id
    WHERE LOWER(e.status::text) IN ('active','published','open')
      AND e.event_date >= (NOW() AT TIME ZONE 'Africa/Kinshasa')::date
    ORDER BY e.event_date ASC, e.event_time ASC NULLS LAST, e.id DESC
    LIMIT $1`, [limit]);
  if (!rows.length) return [];
  const ids = rows.map((r: any) => r.id);
  const { rows: tt } = await db.query('SELECT id, event_id, type_name, price, quantity_total, quantity_sold FROM event_ticket_types WHERE event_id = ANY($1::int[]) ORDER BY id', [ids]);
  return rows.map((r: any) => ({
    eventId: String(r.id), title: r.name, description: r.description || '', imageUrl: absoluteImage(r.image_url),
    eventType: r.onchat_meeting_id ? 'onchat' : (r.event_type || 'live'),
    date: dateOnly(r.event_date), time: r.event_time ? String(r.event_time).slice(0, 5) : null,
    location: r.location || null, organizerName: r.organizerName || null, currency: r.currency || 'USD', eventUrl: `/events/${r.id}`,
    ticketTypes: tt.filter((t: any) => t.event_id === r.id).map((t: any) => ({ id: t.id, type: t.type_name, price: Number(t.price || 0), currency: r.currency || 'USD', quantity: Number(t.quantity_total || 0), sold: Number(t.quantity_sold || 0) })),
  }));
}
