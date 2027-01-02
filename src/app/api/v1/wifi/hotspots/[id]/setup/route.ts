import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
export const dynamic = 'force-dynamic';
const ERR = { success: false, error: 'Service momentanément indisponible.' };
const NOAUTH = { success: false, error: 'Authentification requise.' };
import { regenerateSetup } from '@/lib/wifi-hotspots';
/** POST : nouveau jeton et script d'installation du routeur (l'ancien jeton cesse de fonctionner). */
export async function POST(_r: Request, { params }: { params: { id: string } }) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json(NOAUTH, { status: 401 });
  try { const r = await regenerateSetup(user.id, Number(params.id)); return NextResponse.json(r, { status: r.success ? 200 : 404 }); }
  catch (e) { console.error('[wifi setup]', e); return NextResponse.json(ERR, { status: 500 }); }
}
