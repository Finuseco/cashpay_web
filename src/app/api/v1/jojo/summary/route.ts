import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { requireJojoUser, jojoFail } from '@/lib/jojo-mobile';

export const dynamic = 'force-dynamic';

// Compteurs du profil « Mon Jojo »
export async function GET() {
  try {
    const { user, error } = await requireJojoUser();
    if (error) return error;
    const uid = Number(user.id);
    const q = async (sql: string) => {
      try { const r = await db.query(sql, [uid]); return r.rows; } catch { return []; }
    };
    const [orders, cart, wish, follow] = await Promise.all([
      q('SELECT status, COUNT(*)::int AS n FROM orders WHERE user_id = $1 GROUP BY status'),
      q('SELECT COALESCE(SUM(sci.quantity),0)::int AS n FROM shopping_cart_items sci JOIN shopping_carts sc ON sc.id = sci.cart_id WHERE sc.user_id = $1'),
      q('SELECT COUNT(*)::int AS n FROM wishlist_items wi JOIN wishlists w ON w.id = wi.wishlist_id WHERE w.user_id = $1'),
      q('SELECT COUNT(*)::int AS n FROM boutique_followers WHERE user_id = $1'),
    ]);
    const byStatus: Record<string, number> = {};
    for (const r of orders as any[]) byStatus[r.status] = r.n;
    return NextResponse.json({
      success: true,
      orders: byStatus,
      cartCount: (cart as any[])[0]?.n || 0,
      wishlistCount: (wish as any[])[0]?.n || 0,
      followedCount: (follow as any[])[0]?.n || 0,
    });
  } catch (e: any) {
    return jojoFail(e?.message || 'Erreur.', 500);
  }
}
