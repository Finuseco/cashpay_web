import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { listSettings, setSetting, clearSetting } from '@/lib/platform-settings';
import { logAdminAction } from '@/lib/admin-log';
export const dynamic = 'force-dynamic';

async function admin() {
  const user = await getAuthenticatedUser();
  return user && user.role === 'Admin' ? user : null;
}
const H = { 'Cache-Control': 'private, no-store' };

/** Administrateur général uniquement. GET : liste (secrets masqués). PUT : enregistre. DELETE : retire (retour au fichier .env). */
export async function GET() {
  if (!(await admin())) return NextResponse.json({ success: false, error: 'Accès réservé à l’administrateur général.' }, { status: 403 });
  return NextResponse.json({ success: true, settings: await listSettings() }, { headers: H });
}

export async function PUT(request: NextRequest) {
  const user = await admin();
  if (!user) return NextResponse.json({ success: false, error: 'Accès réservé à l’administrateur général.' }, { status: 403 });
  try {
    const body = await request.json();
    const items: { key: string; value: string }[] = Array.isArray(body.items) ? body.items : [{ key: body.key, value: body.value }];
    for (const it of items) {
      if (!it?.key || typeof it.value !== 'string' || !it.value.trim()) continue;
      await setSetting(String(it.key), it.value, Number(user.id));
      await logAdminAction(Number(user.id), 'settings.set', null, { key: it.key });
    }
    return NextResponse.json({ success: true, settings: await listSettings() }, { headers: H });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e?.message || 'Enregistrement impossible.' }, { status: 400 });
  }
}

export async function DELETE(request: NextRequest) {
  const user = await admin();
  if (!user) return NextResponse.json({ success: false, error: 'Accès réservé à l’administrateur général.' }, { status: 403 });
  try {
    const key = String((await request.json()).key || '');
    await clearSetting(key);
    await logAdminAction(Number(user.id), 'settings.clear', null, { key });
    return NextResponse.json({ success: true, settings: await listSettings() }, { headers: H });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e?.message || 'Suppression impossible.' }, { status: 400 });
  }
}
