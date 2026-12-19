import { NextRequest, NextResponse } from 'next/server';
import { requireGlobalAgent, listClaimsForGlobalAgent, ClaimError } from '@/lib/global-agent-claims';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const agent = await requireGlobalAgent();
    const status = (req.nextUrl.searchParams.get('status') || 'pending').toLowerCase();
    const claims = await listClaimsForGlobalAgent(agent, status);
    return NextResponse.json({ success: true, province: agent.province, claims });
  } catch (e: any) {
    if (e instanceof ClaimError) return NextResponse.json({ success: false, error: e.message }, { status: e.status });
    console.error('[global-agent/claims] GET', e);
    return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 });
  }
}
