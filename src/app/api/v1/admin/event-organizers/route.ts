import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { listOrganizerRequests, decideOrganizer } from '@/lib/event-organizers';
export const dynamic = 'force-dynamic';

async function admin() {
  const s = await getAuthenticatedUser();
  if (!s || s.role !== 'Admin') throw Object.assign(new Error('Session Admin requise.'), { status: 403 });
  return s;
}
export async function GET(request: Request) {
  try {
    await admin();
    const status = new URL(request.url).searchParams.get('status') || 'pending';
    return NextResponse.json({ success: true, requests: await listOrganizerRequests(['pending', 'approved', 'rejected'].includes(status) ? status : 'pending') }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e: any) { return NextResponse.json({ success: false, error: e.message }, { status: e.status || 400 }); }
}
export async function POST(request: Request) {
  try {
    const a = await admin();
    const b = await request.json();
    const id = Number(b.id);
    if (!Number.isSafeInteger(id) || id <= 0 || !['approve', 'reject'].includes(b.action)) throw new Error('Demande invalide.');
    await decideOrganizer(a.id, id, b.action, b.reason);
    return NextResponse.json({ success: true });
  } catch (e: any) { return NextResponse.json({ success: false, error: e.message }, { status: e.status || 400 }); }
}
