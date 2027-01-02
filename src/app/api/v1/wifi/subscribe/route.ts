import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
export const dynamic = 'force-dynamic';
const ERR = { success: false, error: 'Service momentanément indisponible.' };
const NOAUTH = { success: false, error: 'Authentification requise.' };
import { subscribe } from '@/lib/wifi-hotspots';
import { verifyCurrentUserPin } from '@/lib/actions/auth.actions';
/** POST {planId, autoRenew?, sourceCurrency?, pin} : s'abonner (débit du portefeuille, code généré). */
export async function POST(request: Request) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json(NOAUTH, { status: 401 });
  const b = await request.json().catch(() => ({}));
  try {
    const pin = await verifyCurrentUserPin(String(b.pin || ''));
    if (!pin.success) return NextResponse.json({ success: false, error: pin.error || 'Code PIN incorrect.' }, { status: 400 });
    const r = await subscribe(user, b);
    return NextResponse.json(r, { status: r.success ? 200 : 400 });
  } catch (e) { console.error('[wifi subscribe]', e); return NextResponse.json(ERR, { status: 500 }); }
}
