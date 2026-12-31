import { NextResponse } from 'next/server';
import { validateTicket } from '@/lib/actions/event.actions';
export const dynamic = 'force-dynamic';
export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const b = await request.json();
    const code = String(b.ticketCode || '').trim();
    if (!code) return NextResponse.json({ success: false, message: 'Code du billet manquant.' }, { status: 400 });
    const r = await validateTicket(params.id, code);
    return NextResponse.json(r, { status: r.success ? 200 : 400 });
  } catch { return NextResponse.json({ success: false, message: 'Requête invalide.' }, { status: 400 }); }
}
