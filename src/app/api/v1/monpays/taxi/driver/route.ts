import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { myDriver, registerDriver } from '@/lib/monpays-network';
export const dynamic = 'force-dynamic';
export async function GET() {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  try { return NextResponse.json({ success: true, driver: await myDriver(user.id) }); }
  catch (e) { console.error('[taxi driver]', e); return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 }); }
}
/** POST : demande d'inscription chauffeur (validée ensuite par l'équipe). */
export async function POST(request: Request) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  try { const r = await registerDriver(user, await request.json().catch(() => ({}))); return NextResponse.json(r, { status: r.success ? 200 : 400 }); }
  catch (e) { console.error('[taxi driver]', e); return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 }); }
}
