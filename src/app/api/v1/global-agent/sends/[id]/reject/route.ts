import { NextRequest, NextResponse } from 'next/server';
import { requireGlobalAgent, ClaimError } from '@/lib/global-agent-claims';
import { rejectSend } from '@/lib/intl-send';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest, ctx: { params: { id: string } }) {
  try {
    const agent = await requireGlobalAgent();
    const id = Number((await ctx.params).id);
    if (!Number.isInteger(id) || id <= 0) throw new ClaimError('Demande invalide.');
    const b = await req.json().catch(() => ({}));
    return NextResponse.json(await rejectSend(agent, id, String(b.pin ?? ''), String(b.reasonCode ?? b.reason ?? '')));
  } catch (e: any) {
    if (e instanceof ClaimError) return NextResponse.json({ success: false, error: e.message }, { status: e.status });
    console.error('[global-agent/sends] reject', e);
    return NextResponse.json({ success: false, error: 'Opération impossible pour le moment. Réessayez.' }, { status: 500 });
  }
}
