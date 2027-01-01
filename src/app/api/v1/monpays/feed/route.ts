import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { countryFeed } from '@/lib/monpays-geo';
export const dynamic = 'force-dynamic';

/** GET ?limit&offset : publications des entreprises du pays de l'utilisateur connecté. */
export async function GET(request: Request) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  const sp = new URL(request.url).searchParams;
  const limit = Math.min(Math.max(Number(sp.get('limit')) || 30, 1), 60), offset = Math.max(Number(sp.get('offset')) || 0, 0);
  try {
    return NextResponse.json({ success: true, country: user.country, posts: await countryFeed(user.country, limit, offset) });
  } catch (e) {
    console.error('[monpays feed]', e);
    return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 });
  }
}
