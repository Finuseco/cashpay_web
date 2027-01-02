import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
export const dynamic = 'force-dynamic';
const ERR = { success: false, error: 'Service momentanément indisponible.' };
const NOAUTH = { success: false, error: 'Authentification requise.' };
import { createHotspot, myHotspots } from '@/lib/wifi-hotspots';
import { getLocalCurrency } from '@/lib/actions/currency.actions';

/** GET : mes réseaux Wi-Fi (forfaits, abonnés actifs, revenus) et les devises proposables. */
export async function GET() {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json(NOAUTH, { status: 401 });
  try {
    const local = await getLocalCurrency(user);
    return NextResponse.json({ success: true, hotspots: await myHotspots(user.id), currencies: Array.from(new Set(['USD', 'EUR', local?.code].filter(Boolean))) });
  } catch (e) { console.error('[wifi hotspots]', e); return NextResponse.json(ERR, { status: 500 }); }
}
/** POST {name, ssid?, province?, commune?, address?, latitude, longitude} : enregistrer mon réseau (validation requise). */
export async function POST(request: Request) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json(NOAUTH, { status: 401 });
  try { const r = await createHotspot(user, await request.json().catch(() => ({}))); return NextResponse.json(r, { status: r.success ? 200 : 400 }); }
  catch (e) { console.error('[wifi hotspots]', e); return NextResponse.json(ERR, { status: 500 }); }
}
