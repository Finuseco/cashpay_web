import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { isApprovedOrganizer, absoluteImage, dateOnly } from '@/lib/event-organizers';
export const dynamic = 'force-dynamic';

/** Événements de l'organisateur avec ventes, entrées validées et recettes. */
export async function GET() {
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
  try {
    if (!(await isApprovedOrganizer(user))) return NextResponse.json({ success: false, error: 'Espace organisateur non activé.' }, { status: 403 });
    const { rows } = await db.query(`SELECT e.id, e.name, e.description, e.location, e.event_date, e.event_time, e.image_url, e.currency, e.status,
        COALESCE((SELECT SUM(quantity_total) FROM event_ticket_types WHERE event_id=e.id),0)::int AS capacity,
        COALESCE((SELECT SUM(quantity_sold) FROM event_ticket_types WHERE event_id=e.id),0)::int AS sold,
        COALESCE((SELECT SUM(quantity_sold*price) FROM event_ticket_types WHERE event_id=e.id),0) AS revenue,
        (SELECT COUNT(*)::int FROM tickets t WHERE t.event_id=e.id AND t.status='used') AS checked,
        (SELECT MAX(created_at) FROM event_promotions p WHERE p.event_id=e.id) AS "lastPromo"
      FROM events e WHERE e.owner_user_id=$1 ORDER BY e.event_date DESC, e.id DESC`, [user.id]);
    return NextResponse.json({ success: true, events: rows.map(r => ({
      id: String(r.id), title: r.name, description: r.description || '', location: r.location, date: dateOnly(r.event_date), time: r.event_time,
      imageUrl: absoluteImage(r.image_url), currency: r.currency || 'USD', status: r.status, capacity: r.capacity, sold: r.sold, revenue: Number(r.revenue), checked: r.checked, lastPromo: r.lastPromo,
    })) });
  } catch (e) { console.error('[organizer events]', e); return NextResponse.json({ success: false, error: 'Service momentanément indisponible.' }, { status: 500 }); }
}
