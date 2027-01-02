import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { driverPing } from '@/lib/monpays-network';
export const dynamic = 'force-dynamic';
/** POST {latitude, longitude, heading?, online?} : position du chauffeur ; renvoie la course à traiter s'il y en a une. */
export async function POST(request: Request) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  try { const r = await driverPing(user.id, await request.json().catch(() => ({}))); return NextResponse.json(r, { status: r.success ? 200 : 400 }); }
  catch (e) { console.error('[taxi ping]', e); return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 }); }
}
