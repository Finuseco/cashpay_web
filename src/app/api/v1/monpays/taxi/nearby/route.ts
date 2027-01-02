import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { nearbyTaxis } from '@/lib/monpays-network';
export const dynamic = 'force-dynamic';
/** GET ?lat&lng : taxis validés et en ligne autour du client. */
export async function GET(request: Request) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  const sp = new URL(request.url).searchParams;
  const lat = Number(sp.get('lat')), lng = Number(sp.get('lng'));
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return NextResponse.json({ success: false, error: 'Position requise.' }, { status: 400 });
  try { return NextResponse.json({ success: true, taxis: await nearbyTaxis(user.country, lat, lng) }); }
  catch (e) { console.error('[taxi nearby]', e); return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 }); }
}
