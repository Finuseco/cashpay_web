import { NextRequest, NextResponse } from 'next/server';
import { getAgentCreditEligibility, submitAgentCreditRequest } from '@/lib/actions/agent-loan.actions';

export const dynamic = 'force-dynamic';

/** GET ?identifier=<walletId|téléphone>&currency=USD — éligibilité et cautions du client. */
export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams;
  const result = await getAgentCreditEligibility(String(p.get('identifier') || ''), String(p.get('currency') || 'USD'));
  return NextResponse.json(result, { status: result.success ? 200 : 400, headers: { 'Cache-Control': 'private, no-store' } });
}

/** POST — dépose une demande de crédit pour un client de l'agent (PIN de l'agent requis). */
export async function POST(request: NextRequest) {
  let body: any;
  try { body = await request.json(); } catch { return NextResponse.json({ success: false, error: 'Corps invalide.' }, { status: 400 }); }
  const result = await submitAgentCreditRequest({
    identifier: String(body.identifier || ''),
    amount: Number(body.amount),
    currency: String(body.currency || ''),
    durationMonths: Number(body.durationMonths),
    repaymentFrequency: body.repaymentFrequency,
    installmentCount: body.installmentCount === undefined ? undefined : Number(body.installmentCount),
    pin: String(body.pin || ''),
  });
  return NextResponse.json(result, { status: result.success ? 200 : 400 });
}
