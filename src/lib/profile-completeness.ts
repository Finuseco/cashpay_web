import { db } from '@/lib/db';

export const PROFILE_INCOMPLETE_MESSAGE =
  'Complétez votre profil (identité, photo de profil, signature) pour accéder à ce service.';

export class ProfileIncompleteError extends Error {
  code = 'PROFILE_INCOMPLETE';
  missing: string[];
  constructor(missing: string[]) {
    super(PROFILE_INCOMPLETE_MESSAGE);
    this.missing = missing;
  }
}

const LABELS: Record<string, string> = {
  full_name: 'Nom complet', first_name: 'Prénom', last_name: 'Nom', email: 'E-mail', phone: 'Téléphone',
  country: 'Pays', province: 'Province', city: 'Ville', address: 'Adresse', gender: 'Sexe',
  birth_date: 'Date de naissance', birth_place: 'Lieu de naissance', nationality: 'Nationalité',
  marital_status: 'État civil', profession: 'Profession', profile_photo: 'Photo de profil',
  signature_image: 'Signature', id_document: "Pièce d'identité",
};

export async function getProfileCompleteness(userId: number): Promise<{ complete: boolean; missing: string[]; labels: string[] }> {
  const { rows } = await db.query('SELECT * FROM users WHERE id = $1', [userId]);
  const u: any = rows[0];
  if (!u) return { complete: true, missing: [], labels: [] };
  const business = u.account_type === 'business';
  const blank = (v: any) => v === null || v === undefined || String(v).trim() === '';
  const need = ['full_name', 'email', 'phone', 'country', 'province', 'city', 'address', 'profile_photo', 'signature_image'];
  if (!business) need.push('first_name', 'last_name', 'gender', 'birth_date', 'birth_place', 'nationality', 'marital_status', 'profession');
  const missing = need.filter((k) => blank(u[k]));
  let doc: any = null;
  try {
    const r = await db.query('SELECT id_type, id_number, id_front_image FROM user_documents WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [userId]);
    doc = r.rows[0];
  } catch { /* table absente */ }
  if (!doc || blank(doc.id_type) || blank(doc.id_number) || blank(doc.id_front_image)) missing.push('id_document');
  return { complete: missing.length === 0, missing, labels: missing.map((m) => LABELS[m] || m) };
}

export async function assertProfileComplete(userId: number) {
  const c = await getProfileCompleteness(userId);
  if (!c.complete) throw new ProfileIncompleteError(c.missing);
}
