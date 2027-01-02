import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
export const dynamic = 'force-dynamic';
const ERR = { success: false, error: 'Service momentanément indisponible.' };
const NOAUTH = { success: false, error: 'Authentification requise.' };
import { nearbyHotspots } from '@/lib/wifi-hotspots';
/** GET ?lat&lng : réseaux Wi-Fi CashPay validés du pays, du plus proche au plus loin, avec leurs forfaits. */
export async function GET(request: Request) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json(NOAUTH, { status: 401 });
  const sp = new URL(request.url).searchParams;
  const n = (k: string) => { const v = sp.get(k); return v && Number.isFinite(Number(v)) ? Number(v) : null; };
  try { return NextResponse.json({ success: true, hotspots: await nearbyHotspots(user.country, n('lat'), n('lng')) }); }
  catch (e) { console.error('[wifi nearby]', e); return NextResponse.json(ERR, { status: 500 }); }
}
