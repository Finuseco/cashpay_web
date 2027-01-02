import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { toggleFollowCompany } from '@/lib/actions/monpays.actions';

/** POST : suivre / ne plus suivre une activité. */
export async function POST(_r: Request, { params }: { params: { companyId: string } }) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  const id = parseInt(params.companyId, 10);
  if (!Number.isInteger(id)) return NextResponse.json({ success: false, error: 'Page invalide.' }, { status: 400 });
  const r = await toggleFollowCompany(user.id, id);
  return NextResponse.json(r, { status: r.success ? 200 : 400 });
}
