import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/actions/user.actions";
import { fyatuDiagnostics } from "@/services/fyatu";
export const dynamic = "force-dynamic";

/** Réservé à l'Admin connecté : vérifie clé API, adresse, droits et BIN, avec les vraies réponses du fournisseur. */
export async function GET() {
  const user = await getAuthenticatedUser();
  if (!user || user.role !== "Admin") return NextResponse.json({ success: false, error: "Session Admin requise." }, { status: 403 });
  return NextResponse.json({ success: true, ...(await fyatuDiagnostics()) }, { headers: { "Cache-Control": "private, no-store" } });
}
