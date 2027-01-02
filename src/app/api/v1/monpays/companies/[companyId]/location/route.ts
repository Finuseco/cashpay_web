import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { ensureMonpaysGeo } from '@/lib/monpays-geo';
export const dynamic = 'force-dynamic';

/** POST {latitude, longitude, city?} : le propriétaire de la page enregistre la position de son activité. */
export async function POST(request: Request, { params }: { params: { companyId: string } }) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  try {
    const b = await request.json();
    const lat = Number(b.latitude), lng = Number(b.longitude);
    const hasPos = b.latitude != null && b.longitude != null && b.latitude !== '' && b.longitude !== '';
    if (hasPos && (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)) return NextResponse.json({ success: false, error: 'Position invalide.' }, { status: 400 });
    await ensureMonpaysGeo();
    const t = (v: any, n: number) => String(v || '').slice(0, n);
    const { rowCount } = await db.query(`UPDATE monpays_companies SET
        latitude=CASE WHEN $1::boolean THEN $2::double precision ELSE latitude END,
        longitude=CASE WHEN $1::boolean THEN $3::double precision ELSE longitude END,
        city=COALESCE(NULLIF($4,''), city), province=COALESCE(NULLIF($5,''), province), commune=COALESCE(NULLIF($6,''), commune),
        address=COALESCE(NULLIF($7,''), address), services=COALESCE(NULLIF($8,''), services), opening_hours=COALESCE(NULLIF($9,''), opening_hours),
        description=COALESCE(NULLIF($10,''), description)
        WHERE id=$11 AND owner_user_id=$12`,
      [hasPos, hasPos ? lat : 0, hasPos ? lng : 0, t(b.city, 120), t(b.province, 120), t(b.commune, 120), t(b.address, 300), t(b.services, 2000), t(b.openingHours, 200), t(b.description, 2000), params.companyId, user.id]);
    if (!rowCount) return NextResponse.json({ success: false, error: 'Page introuvable.' }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch (e) {
    console.error('[monpays location]', e);
    return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 });
  }
}
