import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { groupPayout } from '@/lib/group-payouts';
import { GroupApiError } from '@/lib/groups-mobile';

export const dynamic = 'force-dynamic';

/** Décaissement du compte groupe (administrateur uniquement, PIN requis). */
export async function POST(req: NextRequest, ctx: { params: { id: string } }) {
  try {
    const user = await getAuthenticatedUser();
    if (!user?.id) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
    const id = Number((await ctx.params).id);
    if (!Number.isInteger(id) || id <= 0) throw new GroupApiError('Groupe invalide.');
    const b = await req.json().catch(() => ({}));
    const destination = b.destination === 'mobile_money' ? 'mobile_money' : b.destination === 'wallet' ? 'wallet' : null;
    if (!destination) throw new GroupApiError('Destination invalide.');
    const out = await groupPayout({
      groupId: id, adminId: Number(user.id), destination,
      identifier: String(b.identifier ?? ''), phone: String(b.phone ?? ''), operator: String(b.operator ?? ''),
      amount: Number(b.amount), note: String(b.note ?? ''), pin: String(b.pin ?? ''),
      requestId: String(b.requestId ?? ''),
    });
    return NextResponse.json(out);
  } catch (e: any) {
    if (e instanceof GroupApiError) return NextResponse.json({ success: false, error: e.message }, { status: e.status });
    console.error('[v1/groups/payout]', e);
    return NextResponse.json({ success: false, error: 'Opération impossible pour le moment. Réessayez.' }, { status: 500 });
  }
}
