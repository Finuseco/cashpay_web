import { NextRequest, NextResponse } from 'next/server';
import { ClaimError } from '@/lib/global-agent-claims';
import { requireUser, quoteSend } from '@/lib/intl-send';

export const dynamic = 'force-dynamic';

/** Frais de transfert (structure INTL_SEND existante) et solde, pour un montant et une devise. */
export async function GET(req: NextRequest) {
  try {
    const user = await requireUser();
    const q = await quoteSend(user, Number(req.nextUrl.searchParams.get('amount')), String(req.nextUrl.searchParams.get('currency') || ''));
    return NextResponse.json({ success: true, ...q });
  } catch (e: any) {
    if (e instanceof ClaimError) return NextResponse.json({ success: false, error: e.message }, { status: e.status });
    console.error('[intl-send] quote', e);
    return NextResponse.json({ success: false, error: 'Opération impossible pour le moment. Réessayez dans quelques instants.' }, { status: 500 });
  }
}
