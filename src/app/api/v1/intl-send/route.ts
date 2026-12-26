import { NextRequest, NextResponse } from 'next/server';
import { ClaimError } from '@/lib/global-agent-claims';
import { originFromRequest } from '@/lib/intl-notify';
import { requireUser, sendOptions, listMySends, createSendRequest } from '@/lib/intl-send';

export const dynamic = 'force-dynamic';
const FAIL = { success: false, error: 'Opération impossible pour le moment. Réessayez dans quelques instants.' };

/** Options (services, pays, devises) + historique de mes envois. */
export async function GET() {
  try {
    const user = await requireUser();
    return NextResponse.json({ success: true, ...(await sendOptions()), sends: await listMySends(user.id) });
  } catch (e: any) {
    if (e instanceof ClaimError) return NextResponse.json({ success: false, error: e.message }, { status: e.status });
    console.error('[intl-send] GET', e); return NextResponse.json(FAIL, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await requireUser();
    const b = await req.json().catch(() => ({}));
    const out = await createSendRequest(user, {
      provider: String(b.provider ?? ''), amount: Number(b.amount), currency: String(b.currency ?? ''),
      destCountry: String(b.destCountry ?? ''), receiverName: String(b.receiverName ?? ''),
      receiverIdType: b.receiverIdType, receiverIdNumber: b.receiverIdNumber, receiverPhone: b.receiverPhone, pin: String(b.pin ?? ''),
    }, originFromRequest(req));
    return NextResponse.json(out);
  } catch (e: any) {
    if (e instanceof ClaimError) return NextResponse.json({ success: false, error: e.message }, { status: e.status });
    console.error('[intl-send] POST', e); return NextResponse.json(FAIL, { status: 500 });
  }
}
