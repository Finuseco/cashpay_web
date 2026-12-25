import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { db } from '@/lib/db';
import { JOJO_TAXONOMY } from '@/lib/jojo-categories';

export const JOJO_CATEGORIES = JOJO_TAXONOMY.map((c) => ({ id: c.id, name: c.name }));

export async function requireJojoUser() {
  const user = await getAuthenticatedUser();
  if (!user) {
    return { user: null as any, error: NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 }) };
  }
  return { user, error: null as NextResponse | null };
}

export function jojoFail(message: string, status = 400) {
  return NextResponse.json({ success: false, error: message }, { status });
}

/** Version allégée d'un produit pour les listes mobiles. */
export function slimProduct(p: any) {
  const promo = Array.isArray(p.promotionalPackages) ? p.promotionalPackages : [];
  return {
    id: String(p.id),
    name: p.name,
    image: p.image,
    price: Number(p.sellingPrice || 0),
    currency: p.currency || 'USD',
    stock: Number(p.stock || 0),
    categoryId: p.categoryId || null,
    boutiqueName: p.boutiqueName || null,
    sellerId: p.seller?.id ? String(p.seller.id) : null,
    sellerName: p.seller?.name || null,
    rating: Number(p.ratingAverage || 0),
    reviews: Number(p.reviewCount || 0),
    sold: Number(p.orderCount || 0),
    hasPromo: promo.length > 0,
    sellerInactive: p.sellerSubscriptionStatus === 'inactive' && !['Admin','SuperAgent','GlobalAgent'].includes(p.sellerRole),
  };
}

/**
 * Vendeurs dont l'abonnement est expiré : leurs produits restent visibles, mais l'achat est bloqué.
 * Seuls les rôles soumis à l'abonnement (Client, Agent, SubSuperAgent) sont concernés ;
 * Admin, SuperAgent et GlobalAgent ne sont jamais bloqués.
 */
export async function blockedSellerIds(sellerIds: Array<string | number>): Promise<Set<string>> {
  const ids = Array.from(new Set(sellerIds.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0)));
  if (!ids.length) return new Set();
  const { rows } = await db.query(
    `SELECT u.id FROM users u
     LEFT JOIN agent_subscriptions s ON s.user_id = u.id
     WHERE u.id = ANY($1::int[])
       AND u.role IN ('Client','Agent','SubSuperAgent')
       AND NOT (COALESCE(s.status,'') = 'active' AND s.current_period_end > NOW())`,
    [ids]
  );
  return new Set(rows.map((r: any) => String(r.id)));
}

export const SELLER_BLOCKED_MSG = "Ce vendeur n'accepte pas de commandes pour le moment.";
