import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { companyProfile } from '@/lib/monpays-geo';
export const dynamic = 'force-dynamic';

/** GET : profil complet d'une entreprise (infos, services, activités, abonnés). */
export async function GET(_r: Request, { params }: { params: { companyId: string } }) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  const id = parseInt(params.companyId, 10);
  if (!Number.isInteger(id)) return NextResponse.json({ success: false, error: 'Page invalide.' }, { status: 400 });
  try {
    const profile = await companyProfile(id, user.id);
    if (!profile) return NextResponse.json({ success: false, error: 'Activité introuvable.' }, { status: 404 });
    return NextResponse.json({ success: true, profile });
  } catch (e) {
    console.error('[monpays profile]', e);
    return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 });
  }
}
