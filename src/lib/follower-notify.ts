import { db } from '@/lib/db';
import { createNotification } from '@/lib/actions/notification.actions';

/** Prévient (notification en base → poussée en temps réel par le WebSocket) les abonnés d'un utilisateur qui publie. Jamais bloquant. */
export async function notifyFollowersOfPublication(publisherId: number, kind: 'video' | 'photo' | 'album' | string) {
  try {
    const pub = await db.query('SELECT full_name FROM users WHERE id=$1', [publisherId]);
    const name = pub.rows[0]?.full_name || 'Un contact';
    const { rows } = await db.query(
      'SELECT DISTINCT follower_user_id AS id FROM user_followers WHERE followed_user_id=$1 AND follower_user_id<>$1 LIMIT 5000',
      [publisherId]
    );
    const what = kind === 'video' ? 'une vidéo' : 'une photo';
    for (const r of rows) {
      await createNotification(Number(r.id), 'Nouvelle publication', `${name} a publié ${what}.`, 'general');
    }
  } catch (e) {
    console.error('[follower-notify]', e);
  }
}

/** Prévient un utilisateur qu'un autre vient de s'abonner à lui. */
export async function notifyNewFollower(followedId: number, followerId: number) {
  try {
    const { rows } = await db.query('SELECT full_name FROM users WHERE id=$1', [followerId]);
    await createNotification(followedId, 'Nouvel abonné', `${rows[0]?.full_name || 'Quelqu’un'} s’est abonné à vous.`, 'new_follower', { followerId });
  } catch (e) {
    console.error('[follower-notify]', e);
  }
}

/** Prévient le propriétaire d'une vidéo d'un like ou d'un commentaire (jamais bloquant, jamais pour soi-même). */
export async function notifyVideoActivity(mediaId: number, actorId: number, kind: 'like' | 'comment' | 'save' | 'share', excerpt?: string) {
  try {
    const m = await db.query("SELECT owner_id FROM media WHERE id=$1 AND owner_type='user'", [mediaId]);
    const ownerId = Number(m.rows[0]?.owner_id);
    if (!ownerId || ownerId === actorId) return;
    const a = await db.query('SELECT full_name FROM users WHERE id=$1', [actorId]);
    const name = a.rows[0]?.full_name || 'Quelqu’un';
    if (kind === 'save') {
      await createNotification(ownerId, 'Vidéo enregistrée', `${name} a enregistré votre vidéo dans ses favoris.`, 'video_save', { actorId, mediaId });
    } else if (kind === 'share') {
      await createNotification(ownerId, 'Vidéo partagée', `${name} a partagé votre vidéo.`, 'video_share', { actorId, mediaId });
    } else if (kind === 'like') {
      await createNotification(ownerId, 'Nouveau like', `${name} a aimé votre vidéo.`, 'video_like', { actorId, mediaId });
    } else {
      const ex = (excerpt || '').trim().slice(0, 80);
      await createNotification(ownerId, 'Nouveau commentaire', `${name} a commenté votre vidéo${ex ? ' : « ' + ex + ' »' : '.'}`, 'video_comment', { actorId, mediaId });
    }
  } catch (e) {
    console.error('[video-activity]', e);
  }
}

/** « X a vu votre profil » : au plus une alerte par visiteur et par 12 h. */
export async function notifyProfileView(profileUserId: number, viewerId: number) {
  try {
    if (!profileUserId || profileUserId === viewerId) return;
    const dup = await db.query(
      "SELECT 1 FROM notifications WHERE user_id=$1 AND actor_id=$2 AND link='onchat-profile' AND created_at > NOW() - INTERVAL '12 hours' LIMIT 1",
      [profileUserId, viewerId]
    ).catch(() => ({ rows: [] as any[] }));
    if (dup.rows.length) return;
    const a = await db.query('SELECT full_name FROM users WHERE id=$1', [viewerId]);
    await createNotification(profileUserId, 'Visite de profil', `${a.rows[0]?.full_name || 'Quelqu’un'} a vu votre profil.`, 'profile_view', { actorId: viewerId });
  } catch (e) { console.error('[profile-view]', e); }
}
