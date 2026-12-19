import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { createGroup } from '@/lib/actions/group.actions';
import { listMyGroups } from '@/lib/groups-mobile';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const user = await getAuthenticatedUser();
    if (!user?.id) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
    return NextResponse.json({ success: true, groups: await listMyGroups(Number(user.id)) });
  } catch (e) {
    console.error('[v1/groups] GET', e);
    return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getAuthenticatedUser();
    if (!user?.id) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
    const b = await req.json().catch(() => ({}));
    const name = String(b.name ?? '').trim();
    const currency = String(b.currency ?? '').toUpperCase();
    const description = String(b.description ?? '').trim().slice(0, 300) || undefined;
    if (name.length < 3 || name.length > 60) return NextResponse.json({ success: false, error: 'Le nom du groupe doit contenir entre 3 et 60 caractères.' }, { status: 400 });
    if (!['USD', 'EUR', 'CDF'].includes(currency)) return NextResponse.json({ success: false, error: 'Devise non prise en charge (USD, EUR ou CDF).' }, { status: 400 });
    const r = await createGroup(user as any, name, currency as 'USD' | 'EUR' | 'CDF', description);
    if (!r.success) return NextResponse.json({ success: false, error: 'Création impossible pour le moment. Réessayez.' }, { status: 500 });
    return NextResponse.json({ success: true, groupId: r.group?.id, walletId: r.group?.group_wallet_id }, { status: 201 });
  } catch (e) {
    console.error('[v1/groups] POST', e);
    return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 });
  }
}
