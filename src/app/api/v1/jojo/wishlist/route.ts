import { NextRequest, NextResponse } from 'next/server';
import { getUserWishlist, toggleUserWishlistItem } from '@/lib/actions/shopping.actions';
import { requireJojoUser, jojoFail, slimProduct } from '@/lib/jojo-mobile';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const { user, error } = await requireJojoUser();
    if (error) return error;
    const list = await getUserWishlist(Number(user.id));
    return NextResponse.json({ success: true, products: list.map(slimProduct) });
  } catch (e: any) {
    return jojoFail(e?.message || 'Impossible de charger la liste de souhaits.', 500);
  }
}

// POST { productId } : ajoute ou retire
export async function POST(req: NextRequest) {
  try {
    const { user, error } = await requireJojoUser();
    if (error) return error;
    const body = await req.json().catch(() => ({}));
    const productId = String(body.productId || '');
    if (!/^\d+$/.test(productId)) return jojoFail('Requête invalide.');
    const res = await toggleUserWishlistItem(Number(user.id), productId);
    if (!res.success) return jojoFail(res.error || 'Erreur.', 500);
    return NextResponse.json({ success: true, isFavorite: res.isFavorite });
  } catch (e: any) {
    return jojoFail(e?.message || 'Erreur.', 500);
  }
}
