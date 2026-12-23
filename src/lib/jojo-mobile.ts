import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';

export const JOJO_CATEGORIES = [
  { id: 'cat-hab', name: 'Habillement' },
  { id: 'cat-elec', name: 'Électronique' },
  { id: 'cat-alim', name: 'Alimentaire' },
  { id: 'cat-cosm', name: 'Cosmétiques' },
  { id: 'cat-quin', name: 'Quincaillerie' },
  { id: 'cat-livre', name: 'Livre' },
  { id: 'cat-auto', name: 'Auto Mobil' },
  { id: 'cat-autre', name: 'Autre' },
];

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
  };
}
