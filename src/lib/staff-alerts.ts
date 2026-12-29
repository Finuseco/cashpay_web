import { db } from '@/lib/db';
import { sendEmail } from '@/services/email';
import { sendSms } from '@/lib/sms';
import { sendWhatsAppTextMessage } from '@/lib/whatsapp';

/**
 * Alertes de demandes à traiter (abonnement TV, envoi/réclamation international, recharge…) :
 *  - l'administrateur général (rôle Admin) reçoit TOUT : alerte dans son interface + e-mail + SMS + WhatsApp (canaux connectés) ;
 *  - un responsable de pays (table staff_service_scopes) ne reçoit que les demandes de SON pays et des services qui lui sont confiés ;
 *  - personne d'autre n'est jamais alerté, et les pays ne sont jamais mélangés.
 * Un envoi qui échoue n'empêche jamais la demande du client.
 */
export type RequestKind = 'tv' | 'intl_send' | 'intl_claim' | 'airtime';
export const REQUEST_KIND_LABEL: Record<RequestKind, string> = {
  tv: 'Abonnement TV', intl_send: 'Envoi international', intl_claim: 'Réclamation internationale', airtime: 'Recharge téléphonique',
};

let ready = false;
export async function ensureStaffScopes() {
  if (ready) return;
  await db.query(`CREATE TABLE IF NOT EXISTS staff_service_scopes (
    id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL, country TEXT NOT NULL, services TEXT[] NOT NULL DEFAULT '{}',
    created_by INTEGER, created_at TIMESTAMPTZ DEFAULT NOW(), UNIQUE (user_id, country))`);
  ready = true;
}

const esc = (v: string) => v.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[c]);

export async function notifyStaffOfRequest(o: {
  kind: RequestKind; country?: string | null; requesterId: number; summary: string; lines: [string, string][]; reference?: string;
}) {
  try {
    await ensureStaffScopes();
    const country = String(o.country || '').trim();
    const admins = await db.query("SELECT id, email, phone FROM users WHERE role = 'Admin' AND COALESCE(status,'active') ILIKE 'active'");
    const scoped = country ? await db.query(
      `SELECT u.id, u.email, u.phone FROM staff_service_scopes s JOIN users u ON u.id = s.user_id
       WHERE LOWER(s.country) = LOWER($1) AND (cardinality(s.services) = 0 OR $2 = ANY(s.services))
         AND COALESCE(u.status,'active') ILIKE 'active'`, [country, o.kind]) : { rows: [] as any[] };
    const seen = new Set<number>();
    const people = [...admins.rows, ...scoped.rows].filter(p => !seen.has(p.id) && seen.add(p.id));
    const label = REQUEST_KIND_LABEL[o.kind];
    const title = `${label} à traiter${country ? ' — ' + country : ''}`;
    const text = `CashPay URGENT: ${label}${country ? ' (' + country + ')' : ''} - ${o.summary}${o.reference ? ' Ref ' + o.reference : ''}. A traiter des que possible.`;
    const html = `<div style="font-family:Arial,sans-serif;max-width:560px"><h2 style="color:#5b21b6">${esc(title)}</h2><p>${esc(o.summary)}</p>
      <table style="border-collapse:collapse;width:100%">${o.lines.filter(l => l[1]).map(([k, v]) => `<tr><td style="padding:6px 8px;border-bottom:1px solid #eee;color:#666">${esc(k)}</td><td style="padding:6px 8px;border-bottom:1px solid #eee"><b>${esc(v)}</b></td></tr>`).join('')}</table>
      <p style="color:#b91c1c"><b>Demande urgente : à traiter le plus vite possible depuis votre interface.</b></p></div>`;
    await Promise.all(people.map(async p => {
      if (p.id === o.requesterId) return;
      try { await db.query("INSERT INTO notifications(user_id,title,description,type,link,is_read) VALUES($1,$2,$3,'general','/',FALSE)", [p.id, title, o.summary + (o.reference ? ` (Réf. ${o.reference})` : '')]); } catch {}
      const jobs: Promise<any>[] = [];
      if (p.email) jobs.push(sendEmail(p.email, title, 'raw', { html }).catch(e => console.error('[staff-alert] mail', e?.message)));
      if (p.phone) {
        const ph = String(p.phone).replace(/[^\d]/g, '');
        jobs.push(sendSms(ph, text).catch(e => console.error('[staff-alert] sms', e?.message)));
        jobs.push(sendWhatsAppTextMessage(ph, text).catch(e => console.error('[staff-alert] wa', e?.message)));
      }
      await Promise.all(jobs);
    }));
  } catch (e) { console.error('[staff-alert]', e); }
}
