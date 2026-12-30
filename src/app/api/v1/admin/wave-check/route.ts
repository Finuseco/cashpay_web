import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { waveSearchByReference, waveCountries } from '@/lib/wave';
export const dynamic = 'force-dynamic';

/** Diagnostic administrateur : la clé Wave est-elle acceptée ? Aucun paiement n'est émis. */
export async function GET() {
  const u = await getAuthenticatedUser();
  if (!u || u.role !== 'Admin') return NextResponse.json({ success: false, error: 'Session Admin requise.' }, { status: 403 });
  try {
    const r = await waveSearchByReference('cashpay-diagnostic');
    return NextResponse.json({ success: true, configured: !!process.env.WAVE_API_KEY, signed: !!process.env.WAVE_SIGNING_SECRET, countries: waveCountries(), httpStatus: r.status, accepted: r.ok, detail: r.json });
  } catch (e: any) { return NextResponse.json({ success: false, error: e.message }); }
}
