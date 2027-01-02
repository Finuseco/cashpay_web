import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { nearbyPoints } from '@/lib/monpays-network';
export const dynamic = 'force-dynamic';
/** GET ?lat&lng&kind=agency|shop|agent|all : points CashPay du pays de l'utilisateur, du plus proche au plus éloigné. */
export async function GET(request: Request) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  const sp = new URL(request.url).searchParams;
  const n = (k: string) => { const v = sp.get(k); return v && Number.isFinite(Number(v)) ? Number(v) : null; };
  try { return NextResponse.json({ success: true, points: await nearbyPoints(user.country, n('lat'), n('lng'), sp.get('kind') || undefined) }); }
  catch (e) { console.error('[monpays points]', e); return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 }); }
}
