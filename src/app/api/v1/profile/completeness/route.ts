import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { getProfileCompleteness } from '@/lib/profile-completeness';

export const dynamic = 'force-dynamic';

export async function GET() {
  const user: any = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Non authentifié' }, { status: 401 });
  const c = await getProfileCompleteness(Number(user.id));
  return NextResponse.json({ success: true, ...c });
}
