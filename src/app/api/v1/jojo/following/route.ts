import { NextRequest, NextResponse } from 'next/server';
import { getFollowedStores, toggleFollowStore } from '@/lib/actions/shopping.actions';
import { requireJojoUser, jojoFail } from '@/lib/jojo-mobile';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const { user, error } = await requireJojoUser();
    if (error) return error;
    const stores = await getFollowedStores(Number(user.id));
    return NextResponse.json({
      success: true,
      stores: stores.map((s) => ({ id: String(s.id), name: s.name, sellerId: String(s.sellerId) })),
    });
  } catch (e: any) {
    return jojoFail(e?.message || 'Erreur.', 500);
  }
}

// POST { sellerId } : suivre / ne plus suivre
export async function POST(req: NextRequest) {
  try {
    const { user, error } = await requireJojoUser();
    if (error) return error;
    const body = await req.json().catch(() => ({}));
    const sellerId = Number(body.sellerId);
    if (!Number.isInteger(sellerId) || sellerId <= 0) return jojoFail('Requête invalide.');
    const res: any = await toggleFollowStore(Number(user.id), sellerId);
    if (!res.success) return jojoFail(res.error || 'Erreur.', 500);
    return NextResponse.json({ success: true, isFollowing: res.isFollowing });
  } catch (e: any) {
    return jojoFail(e?.message || 'Erreur.', 500);
  }
}
