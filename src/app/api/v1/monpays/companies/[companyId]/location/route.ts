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
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return NextResponse.json({ success: false, error: 'Position invalide.' }, { status: 400 });
    await ensureMonpaysGeo();
    const { rowCount } = await db.query('UPDATE monpays_companies SET latitude=$1, longitude=$2, city=COALESCE(NULLIF($3,\'\'), city), province=COALESCE(NULLIF($6,\'\'), province), commune=COALESCE(NULLIF($7,\'\'), commune), address=COALESCE(NULLIF($8,\'\'), address), services=COALESCE(NULLIF($9,\'\'), services), opening_hours=COALESCE(NULLIF($10,\'\'), opening_hours) WHERE id=$4 AND owner_user_id=$5',
      [lat, lng, String(b.city || '').slice(0, 120), params.companyId, user.id, String(b.province || '').slice(0, 120), String(b.commune || '').slice(0, 120), String(b.address || '').slice(0, 300), String(b.services || '').slice(0, 2000), String(b.openingHours || '').slice(0, 200)]);
    if (!rowCount) return NextResponse.json({ success: false, error: 'Page introuvable.' }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch (e) {
    console.error('[monpays location]', e);
    return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 });
  }
}
