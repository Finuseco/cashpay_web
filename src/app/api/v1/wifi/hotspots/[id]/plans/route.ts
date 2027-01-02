import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
export const dynamic = 'force-dynamic';
const ERR = { success: false, error: 'Service momentanément indisponible.' };
const NOAUTH = { success: false, error: 'Authentification requise.' };
import { savePlan } from '@/lib/wifi-hotspots';
/** POST {id?, name, durationMinutes, price, currency, rateLimit?, active?} : créer ou modifier un forfait. */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json(NOAUTH, { status: 401 });
  try { const r = await savePlan(user.id, Number(params.id), await request.json().catch(() => ({}))); return NextResponse.json(r, { status: r.success ? 200 : 400 }); }
  catch (e) { console.error('[wifi plans]', e); return NextResponse.json(ERR, { status: 500 }); }
}
