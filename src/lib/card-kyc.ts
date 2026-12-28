import { db } from '@/lib/db';
import config from '@/config';
import type { FyatuCardholderInput } from '@/services/fyatu';

const ID_TYPES: Record<string, 'PASSPORT' | 'NATIONAL_ID' | 'DRIVERS_LICENSE'> = {
  passport: 'PASSPORT',
  national_id: 'NATIONAL_ID',
  driver_license: 'DRIVERS_LICENSE',
  passeport: 'PASSPORT',
  carte_identite: 'NATIONAL_ID',
  carte_electeur: 'NATIONAL_ID',
  permis_conduire: 'DRIVERS_LICENSE',
};

const iso2 = (v: any) => (/^[A-Za-z]{2}$/.test(String(v || '').trim()) ? String(v).trim().toUpperCase() : '');
const ymd = (v: any) => { if (!v) return ''; const d = new Date(v); return isNaN(d.getTime()) ? '' : d.toISOString().split('T')[0]; };
const absUrl = (p: any) => {
  const s = String(p || '').trim();
  if (!s) return '';
  if (/^https:\/\//i.test(s)) return s;
  const base = String(config.app.nextPublicAppUrl || 'https://app.cashpay-all.com').replace(/\/$/, '');
  return `${base}${s.startsWith('/') ? '' : '/'}${s}`;
};

async function countryIso(value: any): Promise<string> {
  const direct = iso2(value);
  if (direct) return direct;
  const v = String(value || '').trim();
  if (!v) return '';
  try {
    const { rows } = await db.query('SELECT code FROM countries_list WHERE LOWER(name) = LOWER($1) OR UPPER(code) = UPPER($1) LIMIT 1', [v]);
    return iso2(rows[0]?.code);
  } catch { return ''; }
}

async function dialCode(iso: string): Promise<string> {
  try {
    const { rows } = await db.query('SELECT dial_code FROM countries_list WHERE UPPER(code) = $1 LIMIT 1', [iso]);
    return String(rows[0]?.dial_code || '').replace(/\D/g, '');
  } catch { return ''; }
}

function toE164(phone: any, dial: string): string {
  const raw = String(phone || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (raw.startsWith('+')) return `+${digits}`;
  if (dial && digits.startsWith(dial) && digits.length >= dial.length + 7) return `+${digits}`;
  if (dial && digits.startsWith('0')) return `+${dial}${digits.slice(1)}`;
  return dial ? `+${dial}${digits}` : `+${digits}`;
}

export class CardholderProfileError extends Error {}

/** Prépare l'identité envoyée à Fyatu à partir du profil CashPay (profil déjà exigé complet avant l'achat). */
export async function buildCardholderInput(userId: number): Promise<FyatuCardholderInput> {
  const { rows } = await db.query('SELECT * FROM users WHERE id = $1', [userId]);
  const u: any = rows[0];
  if (!u) throw new CardholderProfileError('Utilisateur introuvable.');

  const country = (await countryIso(u.country_code)) || (await countryIso(u.country)) || String(u.id_wallet || '').slice(0, 2).toUpperCase();
  const nationality = (await countryIso(u.nationality)) || country;
  const dob = ymd(u.birth_date);
  const first = String(u.first_name || '').trim() || String(u.full_name || '').trim().split(/\s+/)[0] || '';
  const last = String(u.last_name || '').trim() || String(u.full_name || '').trim().split(/\s+/).slice(1).join(' ');
  const street = String(u.address || '').trim();
  const city = String(u.city || '').trim();
  const email = String(u.email || '').trim();
  if (!first || !last || !email || !dob || !street || !city || !country || !nationality) {
    throw new CardholderProfileError('Votre profil doit être complété (identité, adresse, date de naissance) avant l’émission de la carte.');
  }

  let doc: any = null;
  try {
    const r = await db.query('SELECT id_type, id_number, id_issued_date, id_expiry_date, id_front_image, id_back_image FROM user_documents WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [userId]);
    doc = r.rows[0] || null;
  } catch { /* table absente */ }

  const kycDocument = doc && doc.id_number && doc.id_front_image ? {
    documentType: ID_TYPES[String(doc.id_type || '')] || 'NATIONAL_ID',
    documentNumber: String(doc.id_number),
    issuingCountry: country,
    issuingDate: ymd(doc.id_issued_date) || undefined,
    expiryDate: ymd(doc.id_expiry_date) || undefined,
    frontUrl: absUrl(doc.id_front_image),
    backUrl: doc.id_back_image ? absUrl(doc.id_back_image) : undefined,
    selfieUrl: u.profile_photo ? absUrl(u.profile_photo) : undefined,
  } : undefined;

  const g = String(u.gender || '').toLowerCase();
  return {
    externalId: `user_cp_${userId}`,
    firstName: first,
    lastName: last,
    middleName: u.middle_name ? String(u.middle_name) : undefined,
    email,
    phone: toE164(u.phone, await dialCode(country)) || undefined,
    dateOfBirth: dob,
    nationality,
    gender: g === 'male' ? 'MALE' : g === 'female' ? 'FEMALE' : undefined,
    address: { address: street, city, country, state: u.province ? String(u.province) : undefined },
    kycDocument,
  };
}

/** Mémorise le titulaire Fyatu d'un utilisateur (un seul par personne). */
export async function getStoredCardholder(userId: number): Promise<string | null> {
  const { rows } = await db.query('SELECT cardholder_id FROM fyatu_cardholders WHERE user_id = $1', [userId]);
  return rows[0]?.cardholder_id || null;
}
export async function storeCardholder(userId: number, cardholderId: string) {
  await db.query(
    `INSERT INTO fyatu_cardholders(user_id, cardholder_id) VALUES ($1,$2)
     ON CONFLICT (user_id) DO UPDATE SET cardholder_id = EXCLUDED.cardholder_id`, [userId, cardholderId]);
}
