import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { getProfileCompleteness } from '@/lib/profile-completeness';

export const dynamic = 'force-dynamic';

export async function GET() {
  const user: any = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Non authentifié' }, { status: 401 });
  const c = await getProfileCompleteness(Number(user.id));
  const { db } = await import('@/lib/db');
  const w = await db.query('SELECT id_wallet FROM users WHERE id = $1', [Number(user.id)]);
  const countryCode = String(w.rows[0]?.id_wallet || '').slice(0, 2).toUpperCase();
  return NextResponse.json({ success: true, ...c, countryCode });
}
