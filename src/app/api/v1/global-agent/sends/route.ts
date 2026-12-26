import { NextRequest, NextResponse } from 'next/server';
import { requireGlobalAgent, ClaimError } from '@/lib/global-agent-claims';
import { listSendsForAgent } from '@/lib/intl-send';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const agent = await requireGlobalAgent();
    const sends = await listSendsForAgent(agent, (req.nextUrl.searchParams.get('status') || 'pending').toLowerCase());
    return NextResponse.json({ success: true, province: agent.province, sends });
  } catch (e: any) {
    if (e instanceof ClaimError) return NextResponse.json({ success: false, error: e.message }, { status: e.status });
    console.error('[global-agent/sends] GET', e);
    return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 });
  }
}
