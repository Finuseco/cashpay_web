import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
export const dynamic = 'force-dynamic';
const ERR = { success: false, error: 'Service momentanément indisponible.' };
const NOAUTH = { success: false, error: 'Authentification requise.' };
import { createVouchers } from '@/lib/wifi-hotspots';
/** POST {planId, count} : générer des codes à vendre directement. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json(NOAUTH, { status: 401 });
  const b = await request.json().catch(() => ({}));
  try { const r = await createVouchers(user.id, Number(params.id), Number(b.planId), Number(b.count || 1)); return NextResponse.json(r, { status: r.success ? 200 : 400 }); }
  catch (e) { console.error('[wifi vouchers]', e); return NextResponse.json(ERR, { status: 500 }); }
}
