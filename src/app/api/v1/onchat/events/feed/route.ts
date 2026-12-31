import { NextResponse } from 'next/server';
import { listFeedEvents } from '@/lib/event-organizers';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const requested = Number(new URL(request.url).searchParams.get('limit') || 30);
    const limit = Number.isFinite(requested) && requested > 0 ? Math.min(Math.floor(requested), 60) : 30;
    const events = await listFeedEvents(limit);
    return NextResponse.json({ success: true, events, count: events.length, limit }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[OnChat Events Feed] Error:', error);
    return NextResponse.json({ success: false, error: 'Impossible de récupérer les événements.', events: [], count: 0 }, { status: 500 });
  }
}
