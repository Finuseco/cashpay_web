import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { contributeToGroup } from '@/lib/actions/group.actions';
import { db } from '@/lib/db';
import { memberRole, GroupApiError } from '@/lib/groups-mobile';

export const dynamic = 'force-dynamic';

/** Cotisation d'un membre vers le portefeuille du groupe (PIN requis). */
export async function POST(req: NextRequest, ctx: { params: { id: string } }) {
  try {
    const user = await getAuthenticatedUser();
    if (!user?.id) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
    const id = Number((await ctx.params).id);
    if (!Number.isInteger(id) || id <= 0) throw new GroupApiError('Groupe invalide.');
    if (!(await memberRole(id, Number(user.id)))) throw new GroupApiError('Vous n’êtes pas membre de ce groupe.', 403);
    const b = await req.json().catch(() => ({}));
    const amount = Number(b.amount);
    const currency = String(b.currency ?? '').toUpperCase();
    const pin = String(b.pin ?? '');
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000) throw new GroupApiError('Montant invalide.');
    if (!/^[A-Z]{3,5}$/.test(currency)) throw new GroupApiError('Devise invalide.');
    if (!/^\d{4}$/.test(pin)) throw new GroupApiError('Saisissez votre PIN à 4 chiffres.');
    const gc = await db.query('SELECT currency FROM groups WHERE id=$1', [id]);
    if (gc.rows[0]?.currency !== currency) throw new GroupApiError(`Ce groupe reçoit uniquement des cotisations en ${gc.rows[0]?.currency || 'sa devise'}.`);
    const r = await contributeToGroup({ userId: Number(user.id), groupId: id, amount, currency, pin });
    if (!r.success) throw new GroupApiError(r.error || 'Cotisation impossible.', 400);
    return NextResponse.json({ success: true });
  } catch (e: any) {
    if (e instanceof GroupApiError) return NextResponse.json({ success: false, error: e.message }, { status: e.status });
    console.error('[v1/groups/contribute] POST', e);
    return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 });
  }
}
