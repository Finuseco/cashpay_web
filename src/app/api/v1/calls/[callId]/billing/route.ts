import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { getCallBilling } from '@/lib/onchat-call-billing';

export const dynamic = 'force-dynamic';

/** Reçu de facturation d'un appel, pour l'appelant ou le bénéficiaire. */
export async function GET(_req: Request, { params }: { params: { callId: string } }) {
  try {
    const user = await getAuthenticatedUser();
    if (!user) return NextResponse.json({ success: false, error: 'Connexion requise.' }, { status: 401 });
    const billing = await getCallBilling(params.callId, Number(user.id));
    return NextResponse.json({ success: true, billing });
  } catch {
    return NextResponse.json({ success: false, error: 'Ce service est momentanément indisponible. Réessayez dans quelques instants.' }, { status: 500 });
  }
}
