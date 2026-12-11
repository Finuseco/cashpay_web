import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { findUserForLogin } from "@/lib/actions/auth.actions";
import { verifyGoogleIdToken } from "@/lib/google-id-token";

/**
 * Connexion mobile avec Google : identifie le compte CashPay déjà lié à ce compte Google
 * (colonne users.google_id). Aucun rapprochement automatique par e-mail (jamais de liaison
 * implicite). Le client doit ensuite saisir son PIN comme pour une connexion normale.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const identity = await verifyGoogleIdToken(body?.idToken);
    const { rows } = await db.query("SELECT id_wallet, phone, email FROM users WHERE google_id = $1 LIMIT 1", [identity.sub]);
    if (!rows[0])
      return NextResponse.json(
        {
          success: false,
          code: "google_not_linked",
          error:
            "Ce compte Google n'est lié à aucun compte CashPay. Connectez-vous d'abord avec votre numéro, puis liez Google dans les paramètres.",
        },
        { status: 404 },
      );
    const result = await findUserForLogin(rows[0].id_wallet);
    if (!result.success) return NextResponse.json(result, { status: 404 });
    return NextResponse.json({ ...result, googleVerified: true, isGoogleLinked: true, walletId: rows[0].id_wallet, phone: rows[0].phone, email: rows[0].email });
  } catch (e: any) {
    console.error("[API V1 AUTH GOOGLE]", e?.message);
    return NextResponse.json({ success: false, error: e?.message || "Erreur interne" }, { status: 401 });
  }
}
