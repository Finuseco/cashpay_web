import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { listAllPoints, listDrivers, reviewDriver, savePoint } from '@/lib/monpays-network';
export const dynamic = 'force-dynamic';
async function admin() { const u = await getAuthenticatedUser(); return u && u.role === 'Admin' ? u : null; }
/** GET : points CashPay et chauffeurs taxi (administration). */
export async function GET() {
  const u = await admin();
  if (!u) return NextResponse.json({ success: false, error: 'Accès refusé.' }, { status: 403 });
  try { return NextResponse.json({ success: true, points: await listAllPoints(), drivers: await listDrivers() }); }
  catch (e) { console.error('[admin monpays-network]', e); return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 }); }
}
/** POST {action: point|driver, ...} : enregistrer un point, valider/refuser/suspendre un chauffeur. */
export async function POST(request: Request) {
  const u = await admin();
  if (!u) return NextResponse.json({ success: false, error: 'Accès refusé.' }, { status: 403 });
  const b = await request.json().catch(() => ({}));
  try {
    if (b.action === 'point') { const r = await savePoint(u.id, b); return NextResponse.json(r, { status: r.success ? 200 : 400 }); }
    if (b.action === 'driver' && ['approve', 'reject', 'suspend'].includes(b.decision)) return NextResponse.json(await reviewDriver(Number(b.userId), b.decision, b.reason));
    return NextResponse.json({ success: false, error: 'Action inconnue.' }, { status: 400 });
  } catch (e) { console.error('[admin monpays-network]', e); return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 }); }
}
