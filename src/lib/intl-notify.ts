import fs from 'fs/promises';
import path from 'path';
import { db } from '@/lib/db';
import { sendEmail } from '@/services/email';
import { sendSms } from '@/lib/sms';
import { sendWhatsAppTextMessage } from '@/lib/whatsapp';

/* ------------------------------------------------------------------ */
/* Motifs de rejet : raccourcis uniquement, aucune saisie libre        */
/* ------------------------------------------------------------------ */
export const REJECT_REASONS = [
  { code: 'identity_incomplete', label: 'Identité incomplète' },
  { code: 'identity_mismatch', label: 'Confusion sur l’identité' },
  { code: 'service_unavailable', label: 'Service momentanément indisponible' },
  { code: 'profile_mismatch', label: 'Votre profil ne correspond pas' },
] as const;
export type RejectCode = typeof REJECT_REASONS[number]['code'];

export function isRejectCode(v: any): v is RejectCode {
  return REJECT_REASONS.some(r => r.code === v);
}

export function providerName(p: string): string {
  const k = String(p || '').toLowerCase().replace(/[\s_-]/g, '');
  if (k.includes('western')) return 'Western Union';
  if (k.includes('money')) return 'MoneyGram';
  if (k.includes('ria')) return 'Ria';
  if (k.includes('canal') || k === 'cplus') return 'Canal+';
  if (k.includes('startimes')) return 'StarTimes';
  if (k.includes('bleu') || k.includes('blue') || k === 'blus') return 'Bleu Sat';
  if (k.includes('easy')) return 'EasyTV';
  return p || 'Transfert international';
}
function providerKey(p: string): string | null {
  const k = String(p || '').toLowerCase().replace(/[\s_-]/g, '');
  if (k.includes('western')) return 'westernunion';
  if (k.includes('money')) return 'moneygram';
  if (k.includes('ria')) return 'ria';
  if (k.includes('canal') || k === 'cplus') return 'canalplus';
  if (k.includes('startimes')) return 'startimes';
  if (k.includes('bleu') || k.includes('blue') || k === 'blus') return 'bleusat';
  if (k.includes('easy')) return 'easytv';
  return null;
}

/** Libellé court (stocké / affiché dans l'app) et message complet envoyé au client. */
export function rejectContent(code: RejectCode, kind: 'claim' | 'send', provider: string) {
  const label = REJECT_REASONS.find(r => r.code === code)!.label;
  const svc = providerName(provider);
  const M: Record<RejectCode, { claim: string; send: string }> = {
    identity_incomplete: {
      claim: 'Votre identité est incomplète : nous ne pouvons pas rapprocher votre compte de l’envoi reçu. Complétez votre profil (pièce d’identité, photo de profil, signature), puis soumettez de nouveau votre réclamation.',
      send: 'Les informations d’identité (votre profil ou celles du bénéficiaire) sont incomplètes. Complétez votre profil et indiquez le nom complet du bénéficiaire exactement comme sur sa pièce d’identité, puis renouvelez votre demande.',
    },
    identity_mismatch: {
      claim: `L’identité enregistrée sur votre compte CashPay ne correspond pas à l’identité du bénéficiaire de l’envoi ${svc}. Vérifiez que vous utilisez le compte au nom du bénéficiaire, puis soumettez de nouveau votre réclamation.`,
      send: 'L’identité de votre compte ou celle du bénéficiaire saisie ne correspond pas aux informations vérifiées. Vérifiez le nom du bénéficiaire et sa pièce d’identité, puis renouvelez votre demande.',
    },
    service_unavailable: {
      claim: `Le règlement des envois ${svc} est momentanément indisponible dans votre province. Votre réclamation peut être soumise de nouveau un peu plus tard.`,
      send: `Le service ${svc} est momentanément indisponible dans votre province. Vous pouvez renouveler votre demande un peu plus tard.`,
    },
    profile_mismatch: {
      claim: 'Votre profil ne correspond pas à celui attendu pour cette réclamation. Elle ne peut donc pas être traitée en l’état.',
      send: 'Votre profil ne permet pas d’utiliser ce service pour envoyer de l’argent à la personne indiquée. Votre demande n’a donc pas pu être exécutée.',
    },
  };
  return { label, message: M[code][kind] };
}

/* ------------------------------------------------------------------ */
/* Origine de la demande : application Android ou navigateur           */
/* ------------------------------------------------------------------ */
export interface OriginInfo { client: 'android' | 'web'; appVersion?: string; device?: string; browser?: string; os?: string; ip?: string; }

export function originFromRequest(req: Request): OriginInfo {
  const ua = req.headers.get('user-agent') || '';
  const ipRaw = req.headers.get('x-forwarded-for') || req.headers.get('x-real-ip') || '';
  const ip = ipRaw.split(',')[0].trim() || undefined;
  const m = ua.match(/^CashPay-Android\/([\w.]+)(?:\s*\(([^)]*)\))?/i);
  if (m) return { client: 'android', appVersion: m[1], device: (m[2] || '').replace(/^Android\s*/i, 'Android ').trim() || undefined, ip };
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : undefined;
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad|iOS/.test(ua) ? 'iOS' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : undefined;
  return { client: 'web', browser, os, ip };
}

export function originLabel(o?: OriginInfo | null): string {
  if (!o) return '';
  const where = o.client === 'android'
    ? `Application Android CashPay${o.appVersion ? ` (version ${o.appVersion})` : ''}${o.device ? ` — ${o.device}` : ''}`
    : `Navigateur web${o.browser ? ` ${o.browser}` : ''}${o.os ? ` sur ${o.os}` : ''}`;
  return o.ip ? `${where} — adresse IP ${o.ip}` : where;
}

let originReady = false;
/** Ajoute (une seule fois) les colonnes d'origine aux tables concernées. */
export async function ensureOriginColumns() {
  if (originReady) return;
  try {
    await db.query("ALTER TABLE international_transfer_claims ADD COLUMN IF NOT EXISTS origin_info JSONB");
  } catch (e) { console.error('[intl-notify] claims origin', e); }
  try {
    await db.query("ALTER TABLE intl_send_requests ADD COLUMN IF NOT EXISTS origin_info JSONB");
  } catch (e) { /* la table d'envois est créée par ensureIntlSendTable */ }
  originReady = true;
}

/* ------------------------------------------------------------------ */
/* Gabarit e-mail professionnel (logos et signature en images jointes) */
/* ------------------------------------------------------------------ */
type Att = { filename: string; content: Buffer; contentType?: string; cid?: string };

async function readPublic(...parts: string[]): Promise<Buffer | null> {
  try { return await fs.readFile(path.join(process.cwd(), 'public', ...parts)); } catch { return null; }
}

export interface MailSpec {
  title: string;
  statusLabel: string;
  tone: 'success' | 'danger' | 'info';
  provider?: string;
  greeting: string;
  intro: string;
  rows?: Array<[string, string]>;
  note?: string;
  origin?: OriginInfo | null;
  footerHint?: string;
  /** Texte du bandeau d'en-tête (ex. « Abonnement Canal+ »). Par défaut déduit de l'opérateur. */
  heroTitle?: string;
  heroSub?: string;
}

const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function buildProMail(spec: MailSpec): Promise<{ html: string; attachments: Att[] }> {
  const attachments: Att[] = [];
  const addImg = async (cid: string, file: string[], name: string) => {
    const buf = await readPublic(...file);
    if (buf) { attachments.push({ filename: name, content: buf, contentType: name.endsWith('.jpg') ? 'image/jpeg' : 'image/png', cid, contentDisposition: 'inline' } as any); return true; }
    return false;
  };
  const hasLogo = await addImg('cashpay-logo', ['logos', 'logo.png'], 'cashpay.png');
  const pk = spec.provider ? providerKey(spec.provider) : null;
  const hasProv = pk ? await addImg('provider-logo', ['logos', `${pk}.png`], `${pk}.png`) : false;
  // Image d'en-tête (optionnelle) : public/email/header-<service>.jpg|png, sinon public/email/header.jpg|png
  let hasBg = false;
  const isTv = pk === 'canalplus' || pk === 'startimes' || pk === 'bleusat' || pk === 'easytv';
  for (const f of [pk ? `header-${pk}.jpg` : '', pk ? `header-${pk}.png` : '', isTv ? 'header-tv.jpg' : '', 'header.jpg', 'header.png']) {
    if (!f || hasBg) continue;
    hasBg = await addImg('header-bg', ['email', f], f);
  }
  const hasSig = await addImg('signature', ['email', 'signature.png'], 'signature.png');

  const heroTitle = spec.heroTitle || (pk && isTv ? `Abonnement ${providerName(spec.provider || '')}` : spec.provider ? providerName(spec.provider) : spec.title);
  const tone = { success: '#15803d', danger: '#b91c1c', info: '#7a22d4' }[spec.tone];
  const toneBg = { success: '#ecfdf3', danger: '#fef2f2', info: '#f4ecfd' }[spec.tone];
  const rows = (spec.rows || []).filter(r => r[1] !== '' && r[1] != null).map(([k, v], i) =>
    `<tr style="background:${i % 2 ? '#ffffff' : '#faf7fd'}"><td style="padding:10px 14px;font-size:13px;color:#6b5a82;width:42%;border-bottom:1px solid #eee6f6">${esc(k)}</td><td style="padding:10px 14px;font-size:14px;color:#190a28;font-weight:600;border-bottom:1px solid #eee6f6">${esc(v)}</td></tr>`).join('');
  const logos = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
      <td align="left" style="padding:0">${hasLogo ? '<span style="display:inline-block;background:#ffffff;border-radius:10px;padding:8px 12px"><img src="cid:cashpay-logo" alt="CashPay" height="30" style="display:block;height:30px;width:auto;border:0"></span>' : ''}</td>
      <td align="right" style="padding:0">${hasProv ? `<span style="display:inline-block;background:#ffffff;border-radius:10px;padding:8px 12px"><img src="cid:provider-logo" alt="${esc(providerName(spec.provider || ''))}" height="30" style="display:block;height:30px;width:auto;border:0"></span>` : ''}</td>
    </tr></table>`;
  const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(spec.title)}</title></head>
<body style="margin:0;padding:0;background:#f1eaf8;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#2b2140">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1eaf8"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="640" cellspacing="0" cellpadding="0" style="max-width:640px;width:100%;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e3d7f1">
  <tr><td ${hasBg ? 'background="cid:header-bg"' : ''} bgcolor="#190a28" style="background-color:#190a28;${hasBg ? 'background-image:url(cid:header-bg);background-size:cover;background-position:center;' : 'background-image:linear-gradient(135deg,#190a28,#4b1a8a 70%,#7a22d4);'}padding:0">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:rgba(25,10,40,0.55)"><tr><td style="padding:22px 28px 0">${logos}</td></tr>
      <tr><td style="padding:34px 28px 36px" align="left">
        <div style="font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#d9c2f5;font-weight:700">${esc(spec.heroSub || spec.statusLabel)}</div>
        <div style="font-size:30px;line-height:1.2;font-weight:800;color:#ffffff;margin-top:8px;text-shadow:0 2px 8px rgba(0,0,0,.45)">${esc(heroTitle)}</div>
        <div style="margin-top:14px"><span style="display:inline-block;background:${tone};color:#ffffff;border-radius:999px;padding:6px 16px;font-size:12px;font-weight:700;letter-spacing:.5px">${esc(spec.statusLabel)}</span></div>
      </td></tr></table></td></tr>
  <tr><td style="padding:22px 28px 0"><div style="background:${toneBg};border-left:5px solid ${tone};border-radius:8px;padding:12px 18px">
      <div style="font-size:18px;font-weight:700;color:#190a28">${esc(spec.title)}</div></div></td></tr>
  <tr><td style="padding:22px 28px 6px;font-size:15px;line-height:1.65">
      <p style="margin:0 0 12px">${esc(spec.greeting)}</p>
      <p style="margin:0 0 4px">${esc(spec.intro)}</p></td></tr>
  ${rows ? `<tr><td style="padding:12px 28px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #eee6f6;border-radius:10px;overflow:hidden">${rows}</table></td></tr>` : ''}
  ${spec.note ? `<tr><td style="padding:6px 28px 10px"><div style="background:#faf7fd;border-left:4px solid ${tone};border-radius:6px;padding:12px 16px;font-size:14px;line-height:1.6;color:#3b2d52">${esc(spec.note)}</div></td></tr>` : ''}
  ${spec.origin ? `<tr><td style="padding:4px 28px 6px;font-size:12px;color:#6b5a82;line-height:1.5">Demande effectuée depuis : <b>${esc(originLabel(spec.origin))}</b>. Si vous n’êtes pas à l’origine de cette opération, contactez-nous immédiatement.</td></tr>` : ''}
  <tr><td style="padding:16px 28px 6px;font-size:14px;color:#3b2d52">Cordialement,</td></tr>
  <tr><td style="padding:4px 28px 22px">${hasSig ? '<img src="cid:signature" alt="L’équipe CashPay All — Service Transferts internationaux" width="360" style="display:block;max-width:100%;height:auto;border:0">' : '<b>L’équipe CashPay All</b><br>Service Transferts internationaux'}</td></tr>
  <tr><td style="background:#faf7fd;padding:16px 28px;font-size:11px;color:#6b5a82;text-align:center;line-height:1.6;border-top:1px solid #eee6f6">
      Ce message est généré automatiquement, merci de ne pas y répondre directement. Pour toute question : info@cashpay-all.com · +243 853 868 021<br>
      © ${new Date().getFullYear()} CashPay All — un service de FINUSECO SARL. Tous droits réservés.</td></tr>
</table></td></tr></table></body></html>`;
  return { html, attachments };
}

/* ------------------------------------------------------------------ */
/* Envoi multi-canal : notification in-app, e-mail, SMS, WhatsApp       */
/* ------------------------------------------------------------------ */
export async function notifyCustomer(userId: number, o: { subject: string; inApp: string; sms: string; link?: string; mail: MailSpec }) {
  let u: any = null;
  try { u = (await db.query('SELECT full_name, first_name, email, phone FROM users WHERE id=$1', [userId])).rows[0]; } catch {}
  try {
    await db.query("INSERT INTO notifications(user_id,title,description,type,link,is_read) VALUES($1,$2,$3,'general',$4,FALSE)", [userId, o.subject, o.inApp, o.link || '/receive']);
  } catch (e) { console.error('[intl-notify] in-app', e); }
  if (!u) return;
  const jobs: Promise<any>[] = [];
  if (u.email) {
    jobs.push((async () => {
      const { html, attachments } = await buildProMail(o.mail);
      await sendEmail(u.email, o.subject, 'raw', { html }, attachments);
    })().catch(e => console.error('[intl-notify] email', e)));
  }
  if (u.phone) {
    const phone = String(u.phone).replace(/[^\d]/g, '');
    jobs.push(sendSms(phone, o.sms).catch(e => console.error('[intl-notify] sms', e)));
    jobs.push(sendWhatsAppTextMessage(phone, o.sms).catch(e => console.error('[intl-notify] whatsapp', e)));
  }
  await Promise.all(jobs);
}

export const money = (n: number, cur: string) => `${Number(n).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`;
export const dateFr = (d: Date = new Date()) => d.toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Africa/Kinshasa' });
