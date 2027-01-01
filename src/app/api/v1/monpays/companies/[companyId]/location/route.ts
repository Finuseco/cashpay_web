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
    const { rowCount } = await db.query('UPDATE monpays_companies SET latitude=$1, longitude=$2, city=COALESCE(NULLIF($3,\'\'), city) WHERE id=$4 AND owner_user_id=$5',
      [lat, lng, String(b.city || '').slice(0, 120), params.companyId, user.id]);
    if (!rowCount) return NextResponse.json({ success: false, error: 'Page introuvable.' }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch (e) {
    console.error('[monpays location]', e);
    return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 });
  }
}
