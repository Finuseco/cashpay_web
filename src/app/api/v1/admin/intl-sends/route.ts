import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { db } from '@/lib/db';
import { listSendsForAdmin, approveSend, rejectSend, adminAsAgent } from '@/lib/intl-send';
export const dynamic = 'force-dynamic';

async function admin() {
  const s = await getAuthenticatedUser();
  if (!s || s.role !== 'Admin') throw Object.assign(new Error('Session Admin requise.'), { status: 403 });
  const { rows } = await db.query('SELECT id, id_wallet, full_name, email, country FROM users WHERE id=$1', [s.id]);
  if (!rows[0]) throw Object.assign(new Error('Administrateur introuvable.'), { status: 403 });
  return rows[0];
}

export async function GET(request: Request) {
  try {
    await admin();
    const url = new URL(request.url);
    const rows = await listSendsForAdmin(url.searchParams.get('status') || 'pending', Number(url.searchParams.get('page')) || 0);
    return NextResponse.json({ success: true, sends: rows.slice(0, 50), hasMore: rows.length > 50 }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e: any) { return NextResponse.json({ success: false, error: e.message }, { status: e.status || 400 }); }
}

export async function POST(request: Request) {
  try {
    const a = await admin();
    const b = await request.json();
    const id = Number(b.id);
    if (!Number.isSafeInteger(id) || id <= 0 || typeof b.pin !== 'string') throw new Error('Demande invalide.');
    const agent = adminAsAgent(a);
    if (b.action === 'approve') return NextResponse.json(await approveSend(agent, id, b.pin, String(b.providerReference || '')));
    if (b.action === 'reject') return NextResponse.json(await rejectSend(agent, id, b.pin, String(b.providerReference || '')));
    throw new Error('Action inconnue.');
  } catch (e: any) { return NextResponse.json({ success: false, error: e.message }, { status: e.status || 400 }); }
}
