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
