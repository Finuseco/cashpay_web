import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { createNotification } from '@/lib/actions/notification.actions';
import { REL_KINDS, EXCLUSIVE, KIND_LABEL, getBusy, relFail, type RelKind } from '@/lib/relationships';

export const dynamic = 'force-dynamic';

// GET ?userId= : relations d'un membre (acceptées) ; pour soi-même, avec les demandes en attente.
export async function GET(req: NextRequest) {
  try {
    const me = await getAuthenticatedUser();
    if (!me) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
    const myId = Number(me.id);
    const target = Number(req.nextUrl.searchParams.get('userId') || myId);
    const isMe = target === myId;

    const { rows } = await db.query(
      `SELECT r.id, r.kind, r.status, r.requester_id, r.target_id,
              u.id AS other_id, u.full_name AS other_name, u.profile_photo AS other_photo, u.id_wallet AS other_wallet
         FROM user_relationships r
         JOIN users u ON u.id = CASE WHEN r.requester_id=$1 THEN r.target_id ELSE r.requester_id END
        WHERE (r.requester_id=$1 OR r.target_id=$1) AND r.status IN ('accepted'${isMe ? ",'pending'" : ''})
        ORDER BY r.created_at DESC LIMIT 200`,
      [target]
    );
    const items = rows.map((r: any) => ({
      id: Number(r.id), kind: r.kind, status: r.status,
      direction: Number(r.requester_id) === target ? 'sent' : 'received',
      other: { id: Number(r.other_id), name: r.other_name, photo: r.other_photo, walletId: r.other_wallet },
    }));
    const busyRow = await getBusy(target);
    let mine: any = null;
    if (!isMe) {
      const m = await db.query(
        `SELECT id, kind, status, requester_id FROM user_relationships
          WHERE status IN ('pending','accepted')
            AND ((requester_id=$1 AND target_id=$2) OR (requester_id=$2 AND target_id=$1))`,
        [myId, target]
      );
      mine = m.rows.map((r: any) => ({ id: Number(r.id), kind: r.kind, status: r.status, sentByMe: Number(r.requester_id) === myId }));
    }
    return NextResponse.json({
      success: true,
      items,
      mine: mine || [],
      busy: busyRow ? { kind: busyRow.kind, withName: busyRow.other_name, withId: Number(busyRow.other_id) } : null,
    });
  } catch (e) {
    return NextResponse.json({ success: false, error: relFail(e) }, { status: 500 });
  }
}

// POST { targetUserId, kind } : demander une relation
export async function POST(req: NextRequest) {
  try {
    const me = await getAuthenticatedUser();
    if (!me) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
    const myId = Number(me.id);
    const b = await req.json().catch(() => ({}));
    const targetId = Number(b.targetUserId);
    const kind = String(b.kind) as RelKind;
    if (!Number.isInteger(targetId) || targetId <= 0 || targetId === myId || !REL_KINDS.includes(kind)) {
      return NextResponse.json({ success: false, error: 'Demande invalide.' }, { status: 400 });
    }
    const t = await db.query('SELECT id, full_name FROM users WHERE id=$1', [targetId]);
    if (!t.rows[0]) return NextResponse.json({ success: false, error: 'Membre introuvable.' }, { status: 404 });

    if (EXCLUSIVE.includes(kind)) {
      if (await getBusy(myId)) return NextResponse.json({ success: false, error: 'Vous êtes déjà dans une relation. Mettez-y fin avant d’en demander une autre.' }, { status: 400 });
      if (await getBusy(targetId)) return NextResponse.json({ success: false, error: 'Cette personne est déjà occupée(e).' }, { status: 400 });
    }
    try {
      await db.query('INSERT INTO user_relationships (requester_id, target_id, kind) VALUES ($1,$2,$3)', [myId, targetId, kind]);
    } catch (e: any) {
      if (String(e?.code) === '23505') return NextResponse.json({ success: false, error: 'Une demande existe déjà avec cette personne.' }, { status: 400 });
      throw e;
    }
    await createNotification(targetId, 'Demande de relation', `${me.fullName || me.full_name || 'Un membre'} souhaite être ${KIND_LABEL[kind]} avec vous.`, 'general', { relationKind: kind, fromUserId: myId });
    return NextResponse.json({ success: true });
  } catch (e) {
    return NextResponse.json({ success: false, error: relFail(e) }, { status: 500 });
  }
}
