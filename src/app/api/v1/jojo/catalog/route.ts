import { NextRequest, NextResponse } from 'next/server';
import { getPublicProducts } from '@/lib/actions/shopping.actions';
import { requireJojoUser, slimProduct, jojoFail } from '@/lib/jojo-mobile';
import { JOJO_TAXONOMY, jojoCategoryIds } from '@/lib/jojo-categories';

export const dynamic = 'force-dynamic';

// GET /api/v1/jojo/catalog?category=&q=&sort=new|popular|price_asc|price_desc&page=1&limit=20
export async function GET(req: NextRequest) {
  try {
    const { error } = await requireJojoUser();
    if (error) return error;

    const sp = req.nextUrl.searchParams;
    const category = sp.get('category') || '';
    const q = (sp.get('q') || '').trim().toLowerCase();
    const sort = sp.get('sort') || 'new';
    const page = Math.max(1, parseInt(sp.get('page') || '1', 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(sp.get('limit') || '20', 10) || 20));

    let list = await getPublicProducts({ includeInactiveSellers: true, includeOutOfStock: true });
    const counts: Record<string, number> = {};
    for (const p of list) if (p.categoryId) counts[p.categoryId] = (counts[p.categoryId] || 0) + 1;

    if (category) { const ids = new Set(jojoCategoryIds(category)); list = list.filter((p) => !!p.categoryId && ids.has(p.categoryId)); }
    if (q) list = list.filter((p) => `${p.name} ${p.boutiqueName || ''}`.toLowerCase().includes(q));

    if (sort === 'popular') list.sort((a: any, b: any) => (b.orderCount || 0) - (a.orderCount || 0) || (b.viewCount || 0) - (a.viewCount || 0));
    else if (sort === 'price_asc') list.sort((a, b) => a.sellingPrice - b.sellingPrice);
    else if (sort === 'price_desc') list.sort((a, b) => b.sellingPrice - a.sellingPrice);

    const total = list.length;
    const items = list.slice((page - 1) * limit, page * limit).map(slimProduct);

    return NextResponse.json({
      success: true,
      total,
      page,
      hasMore: page * limit < total,
      categories: JOJO_TAXONOMY.map((c) => ({
        id: c.id, name: c.name, image: c.image || null,
        count: [c.id, ...c.subs.map((x) => x.id)].reduce((n, id) => n + (counts[id] || 0), 0),
        subs: c.subs.map((x) => ({ id: x.id, name: x.name, image: x.image || null, count: counts[x.id] || 0 })),
      })),
      products: items,
    });
  } catch (e: any) {
    return jojoFail(e?.message || 'Impossible de charger le catalogue.', 500);
  }
}
