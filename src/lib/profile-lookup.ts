import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { contactPhone, contactCandidates } from '@/lib/contact-phone';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';

export const publicUrl = (p: string | null | undefined) =>
  !p ? null : /^https?:\/\//i.test(p) ? p : `https://app.cashpay-all.com${p.startsWith('/') ? p : `/${p}`}`;

const COLS = `id, role, phone, id_wallet, full_name, first_name, last_name, country, profile_photo, cover_photo, verification_status, status`;

function profileOf(u: any) {
  return {
    userId: Number(u.id),
    walletId: u.id_wallet,
    fullName: u.full_name || [u.first_name, u.last_name].filter(Boolean).join(' ') || u.id_wallet,
    firstName: u.first_name ?? null,
    lastName: u.last_name ?? null,
    role: u.role ?? null,
    profilePhoto: u.profile_photo ?? null,
    profilePhotoUrl: publicUrl(u.profile_photo),
    coverPhoto: u.cover_photo ?? null,
    coverPhotoUrl: publicUrl(u.cover_photo),
    country: u.country ?? null,
    verificationStatus: u.verification_status ?? null,
  };
}

/** Identifiant de portefeuille (insensible à la casse, espaces ignorés). */
export async function findByWallet(walletId: string) {
  const w = walletId.replace(/\s+/g, '').toUpperCase();
  if (!w || w.length > 40) return null;
  const { rows } = await db.query(
    `SELECT ${COLS} FROM users WHERE UPPER(REPLACE(id_wallet,' ','')) = $1 LIMIT 1`,
    [w],
  );
  return rows[0] ? profileOf(rows[0]) : null;
}

/** Numéro de téléphone : indicatif du pays de l'utilisateur connecté par défaut ; refuse l'ambiguïté. */
export async function findByPhone(phone: string, defaultCountry: string) {
  const normalized = contactPhone(phone, defaultCountry);
  if (!normalized) return null;
  const { rows } = await db.query(
    `SELECT ${COLS} FROM users WHERE REGEXP_REPLACE(phone, '[^0-9]', '', 'g') = ANY($1::text[])`,
    [contactCandidates(normalized, defaultCountry)],
  );
  const matches = rows.filter((r: any) => contactPhone(r.phone || '', r.country) === normalized);
  return matches.length === 1 ? profileOf(matches[0]) : null;
}

/** Recherche réservée aux utilisateurs connectés (évite l'énumération anonyme des comptes). */
export async function lookupResponse(kind: 'wallet' | 'phone' | 'auto', value: string | null) {
  const user = await getAuthenticatedUser().catch(() => null);
  if (!user) return NextResponse.json({ success: false, error: 'Connexion requise.' }, { status: 401 });
  const q = String(value ?? '').trim();
  if (!q) return NextResponse.json({ success: false, error: 'Valeur de recherche manquante.' }, { status: 400 });
  try {
    const country = (user as any).country || 'CD';
    let profile: any = null;
    if (kind === 'wallet' || kind === 'auto') profile = await findByWallet(q);
    if (!profile && (kind === 'phone' || (kind === 'auto' && /^[+0-9][0-9 ()+.-]{6,}$/.test(q)))) profile = await findByPhone(q, country);
    return NextResponse.json({ success: true, found: !!profile, profile });
  } catch (e) {
    console.error('[PROFILE LOOKUP]', e);
    return NextResponse.json({ success: false, error: 'Recherche impossible pour le moment.' }, { status: 500 });
  }
}
