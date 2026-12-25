import { NextRequest, NextResponse } from 'next/server';
import { getProductById, recordProductView, getStoreFollowerInfo, getUserWishlist } from '@/lib/actions/shopping.actions';
import { requireJojoUser, jojoFail, blockedSellerIds } from '@/lib/jojo-mobile';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const { user, error } = await requireJojoUser();
    if (error) return error;

    const p: any = await getProductById(params.id);
    if (!p) return jojoFail('Produit introuvable.', 404);
    await recordProductView(params.id);

    const sellerId = Number(p.seller?.id || 0);
    const [follow, wishlist] = await Promise.all([
      sellerId ? getStoreFollowerInfo(Number(user.id), sellerId) : Promise.resolve({ followerCount: 0, isFollowing: false }),
      getUserWishlist(Number(user.id)),
    ]);

    let sellerWalletId: string | null = null;
    try {
      if (sellerId) {
        const w = await db.query('SELECT wallet_id FROM users WHERE id = $1', [sellerId]);
        sellerWalletId = w.rows[0]?.wallet_id ? String(w.rows[0].wallet_id) : null;
      }
    } catch { sellerWalletId = null; }
    const sellerInactive = sellerId ? (await blockedSellerIds([sellerId])).size > 0 : false;
    return NextResponse.json({
      success: true,
      product: {
        sellerInactive,
        sellerWalletId,
        id: String(p.id),
        name: p.name,
        description: p.description || '',
        image: p.image,
        images: Array.isArray(p.images) ? p.images : [],
        price: Number(p.sellingPrice || 0),
        currency: p.currency || 'USD',
        stock: Number(p.stock || 0),
        weight: Number(p.weight || 0),
        categoryId: p.categoryId || null,
        boutiqueName: p.boutiqueName || null,
        sellerId: p.seller?.id ? String(p.seller.id) : null,
        sellerName: p.seller?.name || null,
        rating: Number(p.ratingAverage || 0),
        reviews: Number(p.reviewCount || 0),
        sold: Number(p.orderCount || 0),
        views: Number(p.viewCount || 0),
        variations: Array.isArray(p.variations) ? p.variations : [],
        promotionalPackages: Array.isArray(p.promotionalPackages) ? p.promotionalPackages : [],
        isDigital: p.categoryId === 'cat-livre',
      },
      isFavorite: wishlist.some((w) => String(w.id) === String(p.id)),
      followerCount: (follow as any).followerCount || 0,
      isFollowing: Boolean((follow as any).isFollowing),
    });
  } catch (e: any) {
    return jojoFail(e?.message || 'Impossible de charger le produit.', 500);
  }
}
