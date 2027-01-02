import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { addDriverStaff, reviewCompany, reviewDriverStaff, reviewHotspot, reviewOverview, savePointStaff } from '@/lib/monpays-review';
export const dynamic = 'force-dynamic';

const deny = (status: number, error: string) => NextResponse.json({ success: false, error }, { status });
async function allowed() { const u = await getAuthenticatedUser(); return u && ['Admin', 'SuperAgent', 'SubSuperAgent'].includes(u.role) ? u : null; }
function friendly(e: any) { const m = String(e?.message || ''); return /gestionnaire|juridiction|pays|session/i.test(m) ? m : 'Service momentanément indisponible.'; }

/** GET ?country= : entreprises, chauffeurs et points à traiter (administration et super agents de leur pays). */
export async function GET(request: Request) {
  if (!(await allowed())) return deny(403, 'Accès réservé aux gestionnaires.');
  try { return NextResponse.json({ success: true, ...(await reviewOverview(new URL(request.url).searchParams.get('country') || undefined)) }); }
  catch (e) { console.error('[management monpays]', e); return deny(500, friendly(e)); }
}

/** POST {action: company|driver|addDriver|point, ...} */
export async function POST(request: Request) {
  if (!(await allowed())) return deny(403, 'Accès réservé aux gestionnaires.');
  const b = await request.json().catch(() => ({}));
  const decision = ['approve', 'reject', 'suspend'].includes(b.decision) ? b.decision : null;
  try {
    let r: any;
    if (b.action === 'company' && decision) r = await reviewCompany(Number(b.id), decision, b.reason);
    else if (b.action === 'driver' && decision) r = await reviewDriverStaff(Number(b.id), decision, b.reason);
    else if (b.action === 'hotspot' && decision) r = await reviewHotspot(Number(b.id), decision);
    else if (b.action === 'addDriver') r = await addDriverStaff(b);
    else if (b.action === 'point') r = await savePointStaff(b);
    else return deny(400, 'Action inconnue.');
    return NextResponse.json(r, { status: r.success ? 200 : 400 });
  } catch (e) { console.error('[management monpays]', e); return deny(500, friendly(e)); }
}
