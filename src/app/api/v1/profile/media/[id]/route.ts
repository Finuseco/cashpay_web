import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs/promises';
import path from 'path';
import { db } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';

export const dynamic = 'force-dynamic';

// DELETE : supprime une de mes photos d'album / images (jamais la photo de profil ou de couverture)
export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getAuthenticatedUser();
    if (!user?.id) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
    const { rows } = await db.query(
      "SELECT id, media_type, file_path FROM media WHERE id=$1 AND owner_type='user' AND owner_id=$2",
      [params.id, user.id]
    );
    const m = rows[0];
    if (!m) return NextResponse.json({ success: false, error: 'Média introuvable.' }, { status: 404 });
    if (m.media_type === 'profile' || m.media_type === 'cover') {
      return NextResponse.json({ success: false, error: 'Changez plutôt votre photo de profil ou de couverture.' }, { status: 400 });
    }
    await db.query('DELETE FROM media WHERE id=$1', [m.id]);
    if (typeof m.file_path === 'string' && m.file_path.startsWith('/images/profiles/') && !m.file_path.includes('..')) {
      await fs.unlink(path.join(process.cwd(), 'public', m.file_path)).catch(() => undefined);
    }
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ success: false, error: 'Suppression impossible pour le moment.' }, { status: 500 });
  }
}

// PATCH { visibility: 'public' | 'private' }
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getAuthenticatedUser();
    if (!user?.id) return NextResponse.json({ success: false, error: 'Authentification requise.' }, { status: 401 });
    const b = await req.json().catch(() => ({}));
    if (!['public', 'private'].includes(String(b.visibility))) return NextResponse.json({ success: false, error: 'Visibilité invalide.' }, { status: 400 });
    const r = await db.query(
      "UPDATE media SET visibility=$3, updated_at=NOW() WHERE id=$1 AND owner_type='user' AND owner_id=$2 AND media_type IN ('image','album_image')",
      [params.id, user.id, b.visibility]
    );
    if (!r.rowCount) return NextResponse.json({ success: false, error: 'Média introuvable.' }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ success: false, error: 'Modification impossible pour le moment.' }, { status: 500 });
  }
}
