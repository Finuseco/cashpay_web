import { NextRequest, NextResponse } from 'next/server';
import { getUserCart, updateUserCart } from '@/lib/actions/shopping.actions';
import { getProductById } from '@/lib/actions/shopping.actions';
import { currentPrice } from '@/lib/utils';
import { requireJojoUser, jojoFail, blockedSellerIds, SELLER_BLOCKED_MSG } from '@/lib/jojo-mobile';

export const dynamic = 'force-dynamic';

function mapCart(items: any[]) {
  return items.map((c) => ({
    id: String(c.id),
    name: c.name,
    image: c.image || null,
    // Prix unitaire automatiquement ramené au palier promotionnel selon la quantité du panier.
    price: currentPrice(c, Number(c.quantity || 0)),
    basePrice: Number(c.sellingPrice || 0),
    currency: c.currency || 'USD',
    quantity: Number(c.quantity || 0),
    sellerName: c.seller?.name || null,
    sellerId: c.seller?.id ? String(c.seller.id) : null,
    promotionalPackages: Array.isArray(c.promotionalPackages) ? c.promotionalPackages : [],
  }));
}

export async function GET() {
  try {
    const { user, error } = await requireJojoUser();
    if (error) return error;
    return NextResponse.json({ success: true, items: mapCart(await getUserCart(Number(user.id))) });
  } catch (e: any) {
    return jojoFail(e?.message || 'Impossible de charger le panier.', 500);
  }
}

// POST { productId, quantity }  (quantity <= 0 retire l'article)
export async function POST(req: NextRequest) {
  try {
    const { user, error } = await requireJojoUser();
    if (error) return error;
    const body = await req.json().catch(() => ({}));
    const productId = String(body.productId || '');
    const quantity = Number(body.quantity);
    if (!/^\d+$/.test(productId) || !Number.isFinite(quantity)) return jojoFail('Requête invalide.');
    if (quantity > 0) {
      const prod: any = await getProductById(productId);
      if (prod?.seller?.id && (await blockedSellerIds([prod.seller.id])).size) return jojoFail(SELLER_BLOCKED_MSG);
    }
    const res = await updateUserCart(Number(user.id), productId, Math.floor(quantity));
    if (!res.success) return jojoFail('Impossible de modifier le panier.', 500);
    return NextResponse.json({ success: true, items: mapCart(res.cart || []) });
  } catch (e: any) {
    return jojoFail(e?.message || 'Impossible de modifier le panier.', 500);
  }
}
