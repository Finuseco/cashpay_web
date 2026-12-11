import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getAuthenticatedUser } from "@/lib/actions/user.actions";
import { verifyGoogleIdToken } from "@/lib/google-id-token";

/** Lier (POST {idToken}) ou délier (DELETE) son compte Google, depuis une session connectée. */
export async function POST(request: Request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user) return NextResponse.json({ success: false, error: "Non authentifié." }, { status: 401 });
    const body = await request.json();
    const identity = await verifyGoogleIdToken(body?.idToken);
    const taken = await db.query("SELECT id FROM users WHERE google_id = $1 AND id <> $2 LIMIT 1", [identity.sub, user.id]);
    if (taken.rows[0])
      return NextResponse.json({ success: false, error: "Ce compte Google est déjà lié à un autre compte CashPay." }, { status: 409 });
    await db.query("UPDATE users SET google_id = $1 WHERE id = $2", [identity.sub, user.id]);
    return NextResponse.json({ success: true, email: identity.email });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: e?.message || "Erreur interne" }, { status: 400 });
  }
}

export async function DELETE() {
  try {
    const user = await getAuthenticatedUser();
    if (!user) return NextResponse.json({ success: false, error: "Non authentifié." }, { status: 401 });
    await db.query("UPDATE users SET google_id = NULL WHERE id = $1", [user.id]);
    return NextResponse.json({ success: true });
  } catch (e: any) {
    return NextResponse.json({ success: false, error: "Erreur interne" }, { status: 500 });
  }
}
