import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { getEligibilityProgress, getLoanLimits } from '@/lib/loan-eligibility';

export const dynamic = 'force-dynamic';

/** Progression d'éligibilité au crédit (barre en %), niveau et plafonds par devise. */
export async function GET() {
  try {
    const user = await getAuthenticatedUser();
    if (!user?.id) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
    const progress = await getEligibilityProgress(Number(user.id));
    const { currencies, nationalCurrency, limits } = await getLoanLimits(Number(user.id), progress.level);
    return NextResponse.json({ success: true, progress, currencies, nationalCurrency, limits });
  } catch (e) {
    console.error('[v1/loans/eligibility]', e);
    return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 });
  }
}
