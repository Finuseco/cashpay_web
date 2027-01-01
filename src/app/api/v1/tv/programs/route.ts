import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { listPublicPrograms, SUBSCRIBE_LINKS } from '@/lib/tv-programs';
export const dynamic = 'force-dynamic';

/** Programmes CashPay TV + liens officiels d'abonnement par opérateur. */
export async function GET(request: Request) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  try {
    const provider = new URL(request.url).searchParams.get('provider');
    return NextResponse.json({ success: true, programs: await listPublicPrograms(provider), providers: SUBSCRIBE_LINKS });
  } catch (e) {
    console.error('[tv programs]', e);
    return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 });
  }
}
