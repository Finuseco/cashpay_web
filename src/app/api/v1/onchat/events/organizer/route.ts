import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { organizerStatus, requestOrganizer } from '@/lib/event-organizers';
export const dynamic = 'force-dynamic';

export async function GET() {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  try { return NextResponse.json({ success: true, organizer: await organizerStatus(user.id), isAdmin: user.role === 'Admin' }); }
  catch (e) { console.error('[event organizer status]', e); return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 }); }
}

export async function POST(request: Request) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  try {
    const b = await request.json();
    await requestOrganizer(user.id, b);
    return NextResponse.json({ success: true, message: 'Demande envoyée. Elle sera examinée par l’équipe CashPay All.' });
  } catch (e: any) { return NextResponse.json({ success: false, error: e.message }, { status: 400 }); }
}
