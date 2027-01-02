import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { requestRide, rideAction, rideStatus } from '@/lib/monpays-network';
export const dynamic = 'force-dynamic';
/** POST {driverId, latitude, longitude, pickupLabel?, destLabel?} : demander un taxi. */
export async function POST(request: Request) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  try { const r = await requestRide(user.id, await request.json().catch(() => ({}))); return NextResponse.json(r, { status: r.success ? 200 : 400 }); }
  catch (e) { console.error('[taxi ride]', e); return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 }); }
}
/** GET ?id= : état de la course (client). PATCH {id, action: cancel|accept|decline|complete}. */
export async function GET(request: Request) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  const id = Number(new URL(request.url).searchParams.get('id'));
  if (!Number.isInteger(id)) return NextResponse.json({ success: false, error: 'Course invalide.' }, { status: 400 });
  try { const r = await rideStatus(user.id, id); return NextResponse.json(r, { status: r.success ? 200 : 404 }); }
  catch (e) { console.error('[taxi ride]', e); return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 }); }
}
export async function PATCH(request: Request) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  const b = await request.json().catch(() => ({}));
  try { const r = await rideAction(user.id, Number(b.id), String(b.action || '')); return NextResponse.json(r, { status: r.success ? 200 : 400 }); }
  catch (e) { console.error('[taxi ride]', e); return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 }); }
}
