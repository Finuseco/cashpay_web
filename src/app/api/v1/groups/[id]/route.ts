import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { groupDetail, GroupApiError } from '@/lib/groups-mobile';

export const dynamic = 'force-dynamic';

export async function GET(_req: NextRequest, ctx: { params: { id: string } }) {
  try {
    const user = await getAuthenticatedUser();
    if (!user?.id) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
    const id = Number((await ctx.params).id);
    if (!Number.isInteger(id) || id <= 0) throw new GroupApiError('Groupe invalide.');
    return NextResponse.json({ success: true, group: await groupDetail(id, Number(user.id)) });
  } catch (e: any) {
    if (e instanceof GroupApiError) return NextResponse.json({ success: false, error: e.message }, { status: e.status });
    console.error('[v1/groups/id] GET', e);
    return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 });
  }
}
