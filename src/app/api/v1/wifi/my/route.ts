import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
export const dynamic = 'force-dynamic';
const ERR = { success: false, error: 'Service momentanément indisponible.' };
const NOAUTH = { success: false, error: 'Authentification requise.' };
import { mySubscriptions, setAutoRenew } from '@/lib/wifi-hotspots';
/** GET : mes abonnements Wi-Fi et leurs codes. PATCH {id, autoRenew} : activer ou couper le renouvellement automatique. */
export async function GET() {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json(NOAUTH, { status: 401 });
  try { return NextResponse.json({ success: true, subscriptions: await mySubscriptions(user.id) }); }
  catch (e) { console.error('[wifi my]', e); return NextResponse.json(ERR, { status: 500 }); }
}
export async function PATCH(request: Request) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json(NOAUTH, { status: 401 });
  const b = await request.json().catch(() => ({}));
  try { const r = await setAutoRenew(user.id, Number(b.id), !!b.autoRenew); return NextResponse.json(r, { status: r.success ? 200 : 404 }); }
  catch (e) { console.error('[wifi my]', e); return NextResponse.json(ERR, { status: 500 }); }
}
