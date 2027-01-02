import { db } from '@/lib/db';
import { countryToCode } from '@/lib/utils';

const BASE = 'https://app.cashpay-all.com';
const abs = (v?: string | null) => (!v ? null : /^(https?:|data:)/i.test(v) ? v : BASE + (v.startsWith('/') ? v : '/' + v));

let ready: Promise<void> | null = null;
/** Ajoute (si besoin) la position GPS et la ville aux pages entreprise MonPays. */
export function ensureMonpaysGeo(): Promise<void> {
  if (!ready) ready = (async () => {
    await db.query(`ALTER TABLE monpays_companies ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION`);
    await db.query(`ALTER TABLE monpays_companies ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION`);
    await db.query(`ALTER TABLE monpays_companies ADD COLUMN IF NOT EXISTS city VARCHAR(120)`);
    await db.query(`ALTER TABLE monpays_companies ADD COLUMN IF NOT EXISTS province VARCHAR(120)`);
    await db.query(`ALTER TABLE monpays_companies ADD COLUMN IF NOT EXISTS commune VARCHAR(120)`);
    await db.query(`ALTER TABLE monpays_companies ADD COLUMN IF NOT EXISTS services TEXT`);
    await db.query(`ALTER TABLE monpays_companies ADD COLUMN IF NOT EXISTS description TEXT`);
    await db.query(`ALTER TABLE monpays_companies ADD COLUMN IF NOT EXISTS reviewed_by INTEGER`);
    await db.query(`ALTER TABLE monpays_companies ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ`);
    await db.query(`ALTER TABLE monpays_companies ADD COLUMN IF NOT EXISTS review_note VARCHAR(300)`);
    await db.query(`ALTER TABLE monpays_companies ADD COLUMN IF NOT EXISTS opening_hours VARCHAR(200)`);
  })().catch(e => { ready = null; throw e; });
  return ready;
}

export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371, rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export type NearbyParams = { country: string | null; lat?: number | null; lng?: number | null; category?: string; province?: string; commune?: string; q?: string; radiusKm?: number; limit?: number };

/** Entreprises vérifiées du pays de l'utilisateur, triées par distance si la position est connue. */
export async function nearbyCompanies(p: NearbyParams) {
  await ensureMonpaysGeo();
  const code = countryToCode(p.country || '');
  const { rows } = await db.query(`
    SELECT mc.id, mc.company_name AS name, mc.logo_url, mc.cover_photo_url, mc.description, mc.category, mc.country,
           mc.address, mc.phone, mc.city, mc.province, mc.commune, mc.latitude, mc.longitude,
           (SELECT COUNT(*)::int FROM monpays_posts mp WHERE mp.author_company_id = mc.id AND mp.status = 'published') AS posts
    FROM monpays_companies mc WHERE mc.status = 'verified'`);
  const q = (p.q || '').trim().toLowerCase();
  const hasPos = typeof p.lat === 'number' && typeof p.lng === 'number' && Number.isFinite(p.lat) && Number.isFinite(p.lng);
  let list = rows
    .filter(r => !code || countryToCode(r.country) === code)
    .filter(r => !p.category || p.category === 'all' || r.category === p.category)
    .filter(r => !p.province || (r.province || '').toLowerCase() === p.province.toLowerCase())
    .filter(r => !p.commune || (r.commune || r.city || '').toLowerCase() === p.commune.toLowerCase())
    .filter(r => !q || `${r.name} ${r.description || ''} ${r.category || ''} ${r.city || ''} ${r.address || ''}`.toLowerCase().includes(q))
    .map(r => {
      const located = r.latitude != null && r.longitude != null;
      const km = hasPos && located ? distanceKm(p.lat as number, p.lng as number, Number(r.latitude), Number(r.longitude)) : null;
      return {
        id: String(r.id), name: r.name, category: r.category, description: r.description, city: r.city, province: r.province, commune: r.commune, address: r.address, phone: r.phone,
        logoUrl: abs(r.logo_url), bannerUrl: abs(r.cover_photo_url), latitude: located ? Number(r.latitude) : null, longitude: located ? Number(r.longitude) : null,
        distanceKm: km != null ? Math.round(km * 10) / 10 : null, posts: r.posts,
      };
    });
  if (hasPos && p.radiusKm) list = list.filter(r => r.distanceKm == null || r.distanceKm <= (p.radiusKm as number));
  list.sort((a, b) => (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9) || a.name.localeCompare(b.name));
  const categories: Record<string, number> = {};
  for (const r of list) if (r.category) categories[r.category] = (categories[r.category] || 0) + 1;
  const provinces: Record<string, number> = {}, communes: Record<string, number> = {};
  for (const r of rows.filter(r => !code || countryToCode(r.country) === code)) {
    if (r.province) provinces[r.province] = (provinces[r.province] || 0) + 1;
    if (r.province && (!p.province || r.province.toLowerCase() === p.province.toLowerCase())) { const c = r.commune || r.city; if (c) communes[c] = (communes[c] || 0) + 1; }
  }
  return { companies: list.slice(0, p.limit || 60), categories, provinces, communes, total: list.length };
}

/** Publications des entreprises du pays de l'utilisateur. */
export async function countryFeed(country: string | null, limit = 30, offset = 0) {
  const code = countryToCode(country || '');
  const { rows } = await db.query(`
    SELECT p.id, p.content, p.media_url, p.created_at, mc.id AS company_id, mc.company_name, mc.logo_url, mc.category, mc.country,
           (SELECT COUNT(*)::int FROM post_likes pl WHERE pl.post_id = p.id) AS likes
    FROM monpays_posts p JOIN monpays_companies mc ON mc.id = p.author_company_id
    WHERE p.status = 'published' AND mc.status = 'verified' ORDER BY p.created_at DESC LIMIT 400`);
  const all = rows.filter(r => !code || countryToCode(r.country) === code);
  return all.slice(offset, offset + limit).map(r => {
    const media = abs(r.media_url);
    return { id: String(r.id), text: r.content, mediaUrl: media, isVideo: !!media && /\.(mp4|webm|mov|m4v)(\?|$)/i.test(media), createdAt: r.created_at, likes: r.likes, companyId: String(r.company_id), companyName: r.company_name, companyLogo: abs(r.logo_url), category: r.category };
  });
}

/** Profil complet d'une entreprise (type page) : infos, services, activités, abonnés. */
export async function companyProfile(companyId: number, userId: number | null) {
  await ensureMonpaysGeo();
  const { rows } = await db.query(`SELECT * FROM monpays_companies WHERE id=$1 AND status='verified'`, [companyId]);
  const c = rows[0];
  if (!c) return null;
  const posts = await db.query(`
    SELECT p.id, p.content, p.media_url, p.created_at,
           (SELECT COUNT(*)::int FROM post_likes pl WHERE pl.post_id = p.id) AS likes
    FROM monpays_posts p WHERE p.author_company_id=$1 AND p.status='published' ORDER BY p.created_at DESC LIMIT 40`, [companyId]);
  let followers = 0, isFollowing = false;
  try {
    followers = (await db.query('SELECT COUNT(*)::int n FROM company_followers WHERE company_id=$1', [companyId])).rows[0].n;
    if (userId) isFollowing = (await db.query('SELECT 1 FROM company_followers WHERE company_id=$1 AND user_id=$2', [companyId, userId])).rows.length > 0;
  } catch {}
  const services = String(c.services || '').split('\n').map((x: string) => x.trim()).filter(Boolean);
  return {
    id: String(c.id), name: c.company_name, category: c.category, description: c.description, website: c.website_url || c.website, phone: c.phone, email: c.email,
    address: c.address, city: c.city, province: c.province, commune: c.commune, openingHours: c.opening_hours, services,
    logoUrl: abs(c.logo_url), bannerUrl: abs(c.cover_photo_url),
    latitude: c.latitude != null ? Number(c.latitude) : null, longitude: c.longitude != null ? Number(c.longitude) : null,
    followers, isFollowing,
    posts: posts.rows.map((r: any) => { const m = abs(r.media_url); return { id: String(r.id), text: r.content, mediaUrl: m, isVideo: !!m && /\.(mp4|webm|mov|m4v)(\?|$)/i.test(m), createdAt: r.created_at, likes: r.likes }; }),
  };
}
