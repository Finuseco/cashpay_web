import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { createNotification } from '@/lib/actions/notification.actions';
import { EXCLUSIVE, KIND_LABEL, getBusy, relFail } from '@/lib/relationships';

export const dynamic = 'force-dynamic';

// POST { id, action: 'accept' | 'decline' | 'cancel' | 'end' }
export async function POST(req: NextRequest) {
  try {
    const me = await getAuthenticatedUser();
    if (!me) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
    const myId = Number(me.id);
    const b = await req.json().catch(() => ({}));
    const id = Number(b.id);
    const action = String(b.action);
    if (!Number.isInteger(id) || !['accept', 'decline', 'cancel', 'end'].includes(action)) {
      return NextResponse.json({ success: false, error: 'Demande invalide.' }, { status: 400 });
    }
    const { rows } = await db.query('SELECT * FROM user_relationships WHERE id=$1', [id]);
    const r = rows[0];
    if (!r || (Number(r.requester_id) !== myId && Number(r.target_id) !== myId)) {
      return NextResponse.json({ success: false, error: 'Relation introuvable.' }, { status: 404 });
    }
    const other = Number(r.requester_id) === myId ? Number(r.target_id) : Number(r.requester_id);
    const myName = me.fullName || me.full_name || 'Un membre';

    if (action === 'accept') {
      if (Number(r.target_id) !== myId || r.status !== 'pending') return NextResponse.json({ success: false, error: 'Demande invalide.' }, { status: 400 });
      if (EXCLUSIVE.includes(r.kind) && ((await getBusy(myId)) || (await getBusy(other)))) {
        return NextResponse.json({ success: false, error: 'L’un de vous est déjà dans une relation.' }, { status: 400 });
      }
      await db.query("UPDATE user_relationships SET status='accepted', responded_at=NOW() WHERE id=$1", [id]);
      await createNotification(other, 'Relation confirmée', `${myName} a accepté : vous êtes maintenant ${KIND_LABEL[r.kind]}.`, 'general');
    } else if (action === 'decline') {
      if (Number(r.target_id) !== myId || r.status !== 'pending') return NextResponse.json({ success: false, error: 'Demande invalide.' }, { status: 400 });
      await db.query("UPDATE user_relationships SET status='declined', responded_at=NOW() WHERE id=$1", [id]);
    } else if (action === 'cancel') {
      if (Number(r.requester_id) !== myId || r.status !== 'pending') return NextResponse.json({ success: false, error: 'Demande invalide.' }, { status: 400 });
      await db.query("UPDATE user_relationships SET status='declined', responded_at=NOW() WHERE id=$1", [id]);
    } else {
      if (r.status !== 'accepted') return NextResponse.json({ success: false, error: 'Demande invalide.' }, { status: 400 });
      await db.query("UPDATE user_relationships SET status='ended', responded_at=NOW() WHERE id=$1", [id]);
    }
    return NextResponse.json({ success: true });
  } catch (e) {
    return NextResponse.json({ success: false, error: relFail(e) }, { status: 500 });
  }
}
