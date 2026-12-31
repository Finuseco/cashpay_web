import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { isApprovedOrganizer, sendPromotion } from '@/lib/event-organizers';
export const dynamic = 'force-dynamic';
export async function POST(_r: Request, { params }: { params: { id: string } }) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  try {
    if (!(await isApprovedOrganizer(user))) throw new Error('Espace organisateur non activé.');
    if (!/^\d+$/.test(params.id)) throw new Error('Événement invalide.');
    const r = await sendPromotion(Number(params.id), user.id);
    return NextResponse.json({ success: true, recipients: r.recipients, message: `Promotion en cours d’envoi à ${r.recipients} utilisateurs.` });
  } catch (e: any) { return NextResponse.json({ success: false, error: e.message }, { status: 400 }); }
}
