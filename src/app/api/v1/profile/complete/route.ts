import { NextResponse } from 'next/server';
import * as bcrypt from 'bcryptjs';
import { db } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { saveBase64Image } from '@/lib/actions/helpers';
import { PROVINCES_BY_COUNTRY } from '@/lib/provinces';
import { getProfileCompleteness } from '@/lib/profile-completeness';
import { verifyUserPin } from '@/lib/actions/auth.actions';

export const dynamic = 'force-dynamic';

const GENDERS = ['male', 'female'];
const MARITAL = ['single', 'married', 'divorced', 'widowed'];
// Valeurs réellement stockées dans user_documents.id_type (comme l'inscription web et les agents).
const ID_TYPES = ['national_id', 'passport', 'driver_license'];
const LEGACY_ID_TYPES: Record<string, string> = { carte_identite: 'national_id', carte_electeur: 'national_id', passeport: 'passport', permis_conduire: 'driver_license' };
const TEXT_FIELDS = ['first_name', 'middle_name', 'last_name', 'company_name', 'birth_place', 'nationality', 'profession', 'city', 'address'];

const clean = (v: any) => (typeof v === 'string' ? v.trim() : '');
const bad = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status });

export async function POST(req: Request) {
  const auth: any = await getAuthenticatedUser();
  if (!auth) return bad('Non authentifié', 401);
  const userId = Number(auth.id);
  let body: any;
  try { body = await req.json(); } catch { return bad('Requête invalide.'); }

  const pin = String(body.pin || '');
  if (!/^\d{4,6}$/.test(pin)) return bad('Saisissez votre code PIN.');
  const { rows } = await db.query('SELECT * FROM users WHERE id=$1', [userId]);
  const u: any = rows[0];
  if (!u) return bad('Utilisateur introuvable.', 404);
  // Même vérification que la connexion : accepte les PIN chiffrés ($2a/$2b/$2y) et les anciens PIN en clair (migrés au passage).
  const pv = await verifyUserPin(userId, pin);
  if (!pv.success) return bad(pv.error || 'Code PIN incorrect.', 400);

  const sets: string[] = [];
  const vals: any[] = [];
  const add = (col: string, v: any) => { vals.push(v); sets.push(`"${col}" = $${vals.length}`); };

  for (const f of TEXT_FIELDS) {
    if (body[f] === undefined) continue;
    const v = clean(body[f]);
    if (v.length > 200) return bad('Une valeur est trop longue.');
    add(f, v || null);
  }
  if (body.gender !== undefined) { if (!GENDERS.includes(body.gender)) return bad('Sexe invalide.'); add('gender', body.gender); }
  if (body.marital_status !== undefined) { if (!MARITAL.includes(body.marital_status)) return bad('État civil invalide.'); add('marital_status', body.marital_status); }
  if (body.birth_date !== undefined) {
    const d = new Date(body.birth_date);
    if (isNaN(d.getTime()) || d > new Date()) return bad('Date de naissance invalide.');
    add('birth_date', d.toISOString().split('T')[0]);
  }
  if (body.province !== undefined) {
    const prov = clean(body.province);
    const list = PROVINCES_BY_COUNTRY[String(u.country_code || '').toUpperCase()] || PROVINCES_BY_COUNTRY[String(u.id_wallet || '').slice(0, 2).toUpperCase()];
    if (!prov) return bad('Choisissez votre province.');
    if (list && !list.includes(prov)) return bad('Province invalide.');
    add('province', prov);
  }
  const photo = await saveBase64Image(body.profile_photo, 'avatars', u.id_wallet);
  if (photo) add('profile_photo', photo);
  const sign = await saveBase64Image(body.signature_image, 'signatures', u.id_wallet);
  if (sign) add('signature_image', sign);

  if (sets.length) {
    vals.push(userId);
    await db.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
  }

  if (body.id_number !== undefined || body.id_front_image) {
    const idTypeRaw = clean(body.id_type);
    const idType = LEGACY_ID_TYPES[idTypeRaw] || idTypeRaw;
    const idNumber = clean(body.id_number);
    if (!ID_TYPES.includes(idType)) return bad("Type de pièce d'identité invalide.");
    if (idNumber.length < 4 || idNumber.length > 40) return bad("Numéro de pièce invalide.");
    const dup = await db.query('SELECT 1 FROM user_documents WHERE id_number = $1 AND user_id <> $2 LIMIT 1', [idNumber, userId]);
    if (dup.rows.length) return bad('Ce numéro de pièce est déjà utilisé par un autre compte.', 409);
    const front = await saveBase64Image(body.id_front_image, 'documents', `${u.id_wallet}_front`);
    const back = await saveBase64Image(body.id_back_image, 'documents', `${u.id_wallet}_back`);
    const ex = await db.query('SELECT id, id_front_image, id_back_image FROM user_documents WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [userId]);
    const date = (v: any) => { const d = new Date(v); return v && !isNaN(d.getTime()) ? d.toISOString().split('T')[0] : null; };
    if (ex.rows[0]) {
      await db.query(
        'UPDATE user_documents SET id_type=$1, id_number=$2, id_issued_date=COALESCE($3,id_issued_date), id_expiry_date=COALESCE($4,id_expiry_date), id_front_image=COALESCE($5,id_front_image), id_back_image=COALESCE($6,id_back_image) WHERE id=$7',
        [idType, idNumber, date(body.id_issued_date), date(body.id_expiry_date), front, back, ex.rows[0].id]
      );
    } else {
      await db.query(
        'INSERT INTO user_documents (user_id, id_type, id_number, id_issued_date, id_expiry_date, id_front_image, id_back_image) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [userId, idType, idNumber, date(body.id_issued_date), date(body.id_expiry_date), front, back]
      );
    }
  }

  const c = await getProfileCompleteness(userId);
  return NextResponse.json({ success: true, ...c });
}
