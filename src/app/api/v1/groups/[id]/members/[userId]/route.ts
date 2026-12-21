import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { removeMemberFromGroup } from '@/lib/actions/group.actions';
import { memberRole, GroupApiError } from '@/lib/groups-mobile';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

/** Retire un membre du groupe. Réservé aux administrateurs ; le dernier administrateur ne peut pas être retiré. */
export async function DELETE(_req: NextRequest, ctx: { params: { id: string; userId: string } }) {
  try {
    const user = await getAuthenticatedUser();
    if (!user?.id) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
    const params = await ctx.params;
    const groupId = Number(params.id);
    const target = Number(params.userId);
    if (!Number.isInteger(groupId) || groupId <= 0 || !Number.isInteger(target) || target <= 0) throw new GroupApiError('Requête invalide.');
    if ((await memberRole(groupId, Number(user.id))) !== 'admin') throw new GroupApiError('Seul un administrateur du groupe peut retirer des membres.', 403);
    const targetRole = await memberRole(groupId, target);
    if (!targetRole) throw new GroupApiError('Ce membre ne fait plus partie du groupe.', 404);
    if (targetRole === 'admin') {
      const { rows } = await db.query("SELECT COUNT(*)::int AS n FROM group_members WHERE group_id=$1 AND role='admin' AND status='active'", [groupId]);
      if ((rows[0]?.n ?? 0) <= 1) throw new GroupApiError('Le dernier administrateur ne peut pas être retiré.', 409);
    }
    const r = await removeMemberFromGroup(groupId, Number(user.id), target);
    if (!r.success) throw new GroupApiError(r.error || 'Retrait impossible.', 409);
    try {
      const g = await db.query('SELECT name FROM groups WHERE id=$1', [groupId]);
      await db.query(
        "INSERT INTO notifications (user_id, title, description, type, link, is_read) VALUES ($1, $2, $3, 'general', $4, FALSE)",
        [target, 'Retiré d’un groupe', `Vous avez été retiré du groupe « ${g.rows[0]?.name || ''} ».`, '/groups']);
    } catch { /* la notification ne bloque pas le retrait */ }
    return NextResponse.json({ success: true });
  } catch (e: any) {
    if (e instanceof GroupApiError) return NextResponse.json({ success: false, error: e.message }, { status: e.status });
    console.error('[v1/groups/members] DELETE', e);
    return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 });
  }
}
