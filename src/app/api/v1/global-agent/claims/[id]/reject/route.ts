import { NextRequest, NextResponse } from 'next/server';
import { requireGlobalAgent, rejectClaimAsGlobalAgent, ClaimError } from '@/lib/global-agent-claims';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest, ctx: { params: { id: string } }) {
  try {
    const agent = await requireGlobalAgent();
    const claimId = Number((await ctx.params).id);
    if (!Number.isInteger(claimId) || claimId <= 0) throw new ClaimError('Réclamation invalide.');
    const b = await req.json().catch(() => ({}));
    return NextResponse.json(await rejectClaimAsGlobalAgent(agent, claimId, String(b.pin ?? ''), String(b.reasonCode ?? b.reason ?? '')));
  } catch (e: any) {
    if (e instanceof ClaimError) return NextResponse.json({ success: false, error: e.message }, { status: e.status });
    console.error('[global-agent/claims] reject', e);
    return NextResponse.json({ success: false, error: 'Opération impossible pour le moment. Réessayez.' }, { status: 500 });
  }
}
