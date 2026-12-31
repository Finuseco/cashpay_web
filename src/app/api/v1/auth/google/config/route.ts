import { NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';

/** Identifiant client « Web » que l'application mobile demande à Google (public, aucun secret). */
export async function GET() {
  const id = String(process.env.GOOGLE_WEB_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '').trim();
  if (!id) return NextResponse.json({ success: false, error: 'Connexion Google non configurée.' }, { status: 503 });
  return NextResponse.json({ success: true, webClientId: id });
}
