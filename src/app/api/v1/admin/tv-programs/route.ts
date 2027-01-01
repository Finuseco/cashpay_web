import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { listAllPrograms, saveProgram, ensureTvPrograms } from '@/lib/tv-programs';
export const dynamic = 'force-dynamic';

async function admin() {
  const user = await getAuthenticatedUser();
  if (!user || user.role !== 'Admin') throw new Error('Session Admin requise.');
  return user;
}
export async function GET() {
  try { await admin(); return NextResponse.json({ success: true, programs: await listAllPrograms() }, { headers: { 'Cache-Control': 'private, no-store' } }); }
  catch (e: any) { return NextResponse.json({ success: false, error: e.message }, { status: 403 }); }
}
/** POST {action:'save', ...programme} | {action:'delete', id} | {action:'toggle', id, active} */
export async function POST(request: Request) {
  try {
    const user = await admin();
    const b = await request.json();
    await ensureTvPrograms();
    if (b.action === 'delete') { await db.query('DELETE FROM tv_programs WHERE id=$1', [Number(b.id)]); return NextResponse.json({ success: true }); }
    if (b.action === 'toggle') { await db.query('UPDATE tv_programs SET is_active=$2 WHERE id=$1', [Number(b.id), !!b.active]); return NextResponse.json({ success: true }); }
    return NextResponse.json({ success: true, ...(await saveProgram(Number(user.id), b)) });
  } catch (e: any) { return NextResponse.json({ success: false, error: e.message }, { status: 400 }); }
}
