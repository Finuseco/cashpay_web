import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
export const dynamic = 'force-dynamic';
export async function GET(_r: Request, { params }: { params: { id: string } }) {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  if (!/^\d+$/.test(params.id)) return NextResponse.json({ success: false, error: 'Événement invalide.' }, { status: 400 });
  try {
    const own = await db.query('SELECT 1 FROM events WHERE id=$1 AND owner_user_id=$2', [params.id, user.id]);
    if (!own.rows[0]) return NextResponse.json({ success: false, error: 'Accès refusé.' }, { status: 403 });
    const { rows } = await db.query(`SELECT t.id, t.ticket_code AS "ticketCode", t.status, t.validation_time AS "checkedAt", u.full_name AS name, tt.type_name AS "ticketType"
      FROM tickets t JOIN users u ON u.id=t.user_id JOIN event_ticket_types tt ON tt.id=t.ticket_type_id WHERE t.event_id=$1 ORDER BY t.created_at DESC LIMIT 500`, [params.id]);
    return NextResponse.json({ success: true, attendees: rows });
  } catch (e) { console.error('[attendees]', e); return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 }); }
}
