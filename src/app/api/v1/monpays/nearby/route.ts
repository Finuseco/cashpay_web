import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { nearbyCompanies } from '@/lib/monpays-geo';
export const dynamic = 'force-dynamic';

/** GET ?lat&lng&category&q&radius : activités locales du pays de l'utilisateur connecté (session), triées par distance. */
export async function GET(request: Request) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  const sp = new URL(request.url).searchParams;
  const num = (k: string) => { const v = sp.get(k); return v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null; };
  try {
    const r = await nearbyCompanies({ country: user.country, lat: num('lat'), lng: num('lng'), category: sp.get('category') || undefined, province: sp.get('province') || undefined, commune: sp.get('commune') || undefined, q: sp.get('q') || undefined, radiusKm: num('radius') || undefined });
    return NextResponse.json({ success: true, country: user.country, ...r });
  } catch (e) {
    console.error('[monpays nearby]', e);
    return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 });
  }
}
