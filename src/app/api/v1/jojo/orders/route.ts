import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { createOrder, getUserCart } from '@/lib/actions/shopping.actions';
import { requireJojoUser, jojoFail, blockedSellerIds, SELLER_BLOCKED_MSG } from '@/lib/jojo-mobile';

export const dynamic = 'force-dynamic';

function parseImages(v: any): string[] {
  if (Array.isArray(v)) return v;
  try { const x = JSON.parse(v); return Array.isArray(x) ? x : []; } catch { return []; }
}

// GET : commandes de l'utilisateur avec toutes les lignes (suivi)
export async function GET() {
  try {
    const { user, error } = await requireJojoUser();
    if (error) return error;
    const { rows: orders } = await db.query(
      `SELECT o.id, o.reference, o.total_amount, o.status, o.created_at, o.shipping_cost, o.vat_amount,
              o.shipping_address_id, COALESCE(o.currency, t.currency) AS currency,
              ua.label AS addr_label, ua.address AS addr_address, ua.city AS addr_city, ua.province AS addr_province
       FROM orders o
       LEFT JOIN transactions t ON t.id = o.transaction_id
       LEFT JOIN user_addresses ua ON ua.id = o.shipping_address_id
       WHERE o.user_id = $1
       ORDER BY o.created_at DESC
       LIMIT 100`,
      [user.id]
    );
    const ids = orders.map((o: any) => o.id);
    const itemsByOrder: Record<string, any[]> = {};
    if (ids.length) {
      const { rows: items } = await db.query(
        `SELECT oi.order_id, oi.quantity, oi.unit_price, p.id AS product_id, p.name, p.images, p.category_id,
                u.full_name AS seller_name
         FROM order_items oi
         JOIN products p ON p.id = oi.product_id
         LEFT JOIN users u ON u.id = p.agent_id
         WHERE oi.order_id = ANY($1::int[])`,
        [ids]
      );
      for (const it of items) {
        (itemsByOrder[it.order_id] ||= []).push({
          productId: String(it.product_id),
          name: it.name,
          image: parseImages(it.images)[0] || null,
          quantity: Number(it.quantity),
          unitPrice: Number(it.unit_price),
          sellerName: it.seller_name || null,
          isDigital: it.category_id === 'cat-livre',
        });
      }
    }
    return NextResponse.json({
      success: true,
      orders: orders.map((o: any) => ({
        id: String(o.id),
        reference: o.reference,
        total: Number(o.total_amount || 0),
        shipping: Number(o.shipping_cost || 0),
        vat: Number(o.vat_amount || 0),
        currency: o.currency || 'USD',
        status: o.status,
        createdAt: new Date(o.created_at).toISOString(),
        address: o.shipping_address_id
          ? `${o.addr_label || ''} · ${o.addr_address || ''}, ${o.addr_city || ''} ${o.addr_province || ''}`.trim()
          : null,
        items: itemsByOrder[o.id] || [],
      })),
    });
  } catch (e: any) {
    return jojoFail(e?.message || 'Impossible de charger les commandes.', 500);
  }
}

// POST { pin, shippingAddressId? } : paie TOUT le panier depuis le compte CashPay (createOrder vérifie PIN, stock, prix, solde)
export async function POST(req: NextRequest) {
  try {
    const { user, error } = await requireJojoUser();
    if (error) return error;
    const b = await req.json().catch(() => ({}));
    const pin = String(b.pin || '');
    if (!/^\d{4,6}$/.test(pin)) return jojoFail('PIN invalide.');
    const cart = await getUserCart(Number(user.id));
    if (!cart.length) return jojoFail('Votre panier est vide.');
    const blocked = await blockedSellerIds(cart.map((c: any) => c.seller?.id).filter(Boolean));
    if (blocked.size) return jojoFail(SELLER_BLOCKED_MSG + ' Retirez ses articles du panier pour continuer.');
    const res = await createOrder({
      user,
      items: cart,
      totalPrice: 0,
      currency: 'USD',
      pin,
      shippingCost: 0,
      vatAmount: 0,
      shippingAddressId: b.shippingAddressId ? String(b.shippingAddressId) : undefined,
    } as any);
    if (!res.success || !res.order) return jojoFail(res.error || 'Paiement impossible.');
    return NextResponse.json({
      success: true,
      order: {
        id: String(res.order.id),
        reference: res.order.reference,
        total: Number(res.order.totalAmount),
        shipping: Number((res.order as any).shippingCost || 0),
        vat: Number((res.order as any).vatAmount || 0),
        currency: (res.order as any).currency || 'USD',
        status: res.order.status,
      },
    });
  } catch (e: any) {
    return jojoFail(e?.message || 'Paiement impossible.', 500);
  }
}
