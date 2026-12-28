import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/actions/user.actions";
import { db } from "@/lib/db";
import { purchaseCard } from "@/lib/actions/card.actions";
import { logAdminAction } from "@/lib/admin-log";
export const dynamic = "force-dynamic";

/**
 * L'administrateur attribue une carte virtuelle à un utilisateur.
 * Les frais d'achat sont débités automatiquement du portefeuille de l'utilisateur (même règle que l'achat par l'utilisateur).
 * Corps : { identifier: id_wallet | e-mail | téléphone, brand: 'visa'|'mastercard', currency: 'USD'|'EUR' }
 */
export async function POST(request: Request) {
  const admin = await getAuthenticatedUser();
  if (!admin || admin.role !== "Admin") return NextResponse.json({ success: false, error: "Session Admin requise." }, { status: 403 });
  let body: any = {};
  try { body = await request.json(); } catch {}
  const identifier = String(body.identifier || "").trim();
  const brand = String(body.brand || "").toLowerCase();
  const currency = String(body.currency || "").toUpperCase();
  if (!identifier) return NextResponse.json({ success: false, error: "Indiquez l'identifiant, l'e-mail ou le téléphone de l'utilisateur." }, { status: 400 });
  if (!["visa", "mastercard"].includes(brand)) return NextResponse.json({ success: false, error: "Marque invalide (visa ou mastercard)." }, { status: 400 });
  if (!["USD", "EUR"].includes(currency)) return NextResponse.json({ success: false, error: "Devise invalide (USD ou EUR)." }, { status: 400 });

  const digits = identifier.replace(/\D/g, "");
  const { rows } = await db.query(
    `SELECT * FROM users WHERE UPPER(id_wallet) = UPPER($1) OR LOWER(email) = LOWER($1) OR ($2 <> '' AND REGEXP_REPLACE(COALESCE(phone,''), '\\D', '', 'g') = $2) LIMIT 2`,
    [identifier, digits]);
  if (rows.length === 0) return NextResponse.json({ success: false, error: "Utilisateur introuvable." }, { status: 404 });
  if (rows.length > 1) return NextResponse.json({ success: false, error: "Plusieurs utilisateurs correspondent : utilisez l'identifiant de portefeuille." }, { status: 409 });
  const target: any = rows[0];

  const result = await purchaseCard({ user: target, card_type: "virtuelle", brand: brand as any, currency, pin: "" });
  await logAdminAction(Number(admin.id), "card.issue", Number(target.id), { brand, currency, ok: result.success, error: result.error || null });
  if (!result.success) return NextResponse.json({ success: false, error: result.error || "Carte non attribuée." }, { status: 422 });
  return NextResponse.json({ success: true, message: `Carte ${brand.toUpperCase()} ${currency} attribuée à ${target.full_name || target.id_wallet}. Les frais ont été débités de son portefeuille.` });
}
