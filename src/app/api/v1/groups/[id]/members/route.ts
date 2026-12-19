import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { addMemberToGroup } from '@/lib/actions/group.actions';
import { memberRole, resolveWalletId, GroupApiError } from '@/lib/groups-mobile';

export const dynamic = 'force-dynamic';

/** Ajoute un membre (ID wallet ou téléphone). Réservé aux administrateurs du groupe. */
export async function POST(req: NextRequest, ctx: { params: { id: string } }) {
  try {
    const user = await getAuthenticatedUser();
    if (!user?.id) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
    const id = Number((await ctx.params).id);
    if (!Number.isInteger(id) || id <= 0) throw new GroupApiError('Groupe invalide.');
    if ((await memberRole(id, Number(user.id))) !== 'admin') throw new GroupApiError('Seul un administrateur du groupe peut ajouter des membres.', 403);
    const b = await req.json().catch(() => ({}));
    const walletId = await resolveWalletId(String(b.identifier ?? ''));
    if (!walletId) throw new GroupApiError('Aucun compte trouvé avec cet identifiant ou ce numéro.', 404);
    const r = await addMemberToGroup(id, Number(user.id), walletId);
    if (!r.success) throw new GroupApiError(r.error || 'Ajout impossible.', 409);
    return NextResponse.json({ success: true });
  } catch (e: any) {
    if (e instanceof GroupApiError) return NextResponse.json({ success: false, error: e.message }, { status: e.status });
    console.error('[v1/groups/members] POST', e);
    return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 });
  }
}
