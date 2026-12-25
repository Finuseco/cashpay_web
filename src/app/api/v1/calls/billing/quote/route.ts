import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { quoteCallBilling } from '@/lib/onchat-call-billing';

export const dynamic = 'force-dynamic';

/** Tarifs par minute (USD / EUR), soldes de l'appelant et possibilité d'appeler. */
export async function GET() {
  try {
    const user = await getAuthenticatedUser();
    if (!user) return NextResponse.json({ success: false, error: 'Connexion requise.' }, { status: 401 });
    return NextResponse.json(await quoteCallBilling(Number(user.id)));
  } catch {
    return NextResponse.json({ success: false, error: 'Ce service est momentanément indisponible. Réessayez dans quelques instants.' }, { status: 500 });
  }
}
