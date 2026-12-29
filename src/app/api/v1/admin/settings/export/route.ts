import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { exportMessagingSettings } from '@/lib/platform-settings';
export const dynamic = 'force-dynamic';

/** Pour le processus de l'application administrateur : clés de messagerie (e-mail, WhatsApp, SMS) en clair. */
export async function GET() {
  const user = await getAuthenticatedUser();
  if (!user || user.role !== 'Admin') return NextResponse.json({ success: false }, { status: 403 });
  return NextResponse.json({ success: true, values: await exportMessagingSettings() }, { headers: { 'Cache-Control': 'private, no-store' } });
}
