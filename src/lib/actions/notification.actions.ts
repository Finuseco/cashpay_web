

'use server';

import type { Notification } from '@/lib/types';
import { db } from '../db';
import { handleDbError } from './helpers';

let actorColumnReady = false;
async function ensureActorColumn() {
    if (actorColumnReady) return;
    try { await db.query('ALTER TABLE notifications ADD COLUMN IF NOT EXISTS actor_id BIGINT'); actorColumnReady = true; } catch { /* sans colonne : pas d'avatar, rien d'autre ne change */ }
}

export async function getNotifications(userId: number, limit: number = 20): Promise<Notification[]> {
    try {
        await ensureActorColumn();
        const { rows } = await db.query(
            `SELECT n.*, a.profile_photo AS actor_avatar, a.full_name AS actor_name
               FROM notifications n LEFT JOIN users a ON a.id = n.actor_id
              WHERE n.user_id = $1 ORDER BY n.created_at DESC LIMIT $2`, [userId, limit]);
        return rows.map(row => ({
            avatar: row.actor_avatar || null,
            actorName: row.actor_name || null,
            id: row.id,
            title: row.title,
            description: row.description,
            timestamp: new Date(row.created_at).toISOString(),
            read: Boolean(row.is_read),
            type: row.type,
            link: row.link,
        }));
    } catch (error) {
        handleDbError(error, 'fetching notifications');
        return [];
    }
}

export async function createNotification(
    userId: number, 
    title: string, 
    description: string,
    type: 'new_message' | 'missed_audio_call' | 'missed_video_call' | 'meeting_invite' | 'general' | 'game_invite' | 'pos_sale' | 'new_follower' | 'video_like' | 'video_comment' | 'photo_like' | 'video_save' | 'video_share' | 'profile_view' = 'general',
    metadata?: Record<string, any>
): Promise<void> {
    try {
        let link: string | null = null;
        if (type === 'new_message' && metadata?.contactId) {
            link = `/feedback?contactId=${metadata.contactId}`;
        } else if (type === 'missed_audio_call' && metadata?.contactId) {
            link = `/feedback?contactId=${metadata.contactId}&call=true`;
        } else if (type === 'missed_video_call' && metadata?.contactId) {
            link = `/feedback?contactId=${metadata.contactId}&call=true`;
        } else if (type === 'pos_sale') {
            link = `/agent/history`;
        } else if (type === 'new_follower' && metadata?.followerId) {
            link = `/agent/sellers/${metadata.followerId}`;
        } else if (type === 'profile_view') {
            link = 'onchat-profile';
        } else if ((type === 'video_like' || type === 'video_comment' || type === 'photo_like' || type === 'video_save' || type === 'video_share') && metadata?.mediaId) {
            link = `onchat-media:${metadata.mediaId}`;
        }

        await ensureActorColumn();
        const actorRaw = metadata?.actorId ?? metadata?.contactId ?? metadata?.followerId ?? null;
        const actorId = actorRaw != null && Number.isFinite(Number(actorRaw)) ? Number(actorRaw) : null;
        if (actorColumnReady) {
            try {
                await db.query('INSERT INTO notifications (user_id, title, description, type, link, is_read, actor_id) VALUES ($1, $2, $3, $4, $5, $6, $7)', [userId, title, description, type, link, false, actorId]);
            } catch (e) {
                // Si la base refuse un nouveau type (contrainte), on enregistre quand même l'alerte en « general ».
                await db.query('INSERT INTO notifications (user_id, title, description, type, link, is_read, actor_id) VALUES ($1, $2, $3, $4, $5, $6, $7)', [userId, title, description, 'general', link, false, actorId]);
            }
        } else {
            await db.query('INSERT INTO notifications (user_id, title, description, type, link, is_read) VALUES ($1, $2, $3, $4, $5, $6)', [userId, title, description, type, link, false]);
        }
    } catch (error) {
        handleDbError(error, 'creating notification');
    }
}

export async function markNotificationAsRead(notificationId: number, userId: number): Promise<void> {
    try {
        await db.query('UPDATE notifications SET is_read = true WHERE id = $1 AND user_id = $2', [notificationId, userId]);
    } catch (error) {
        handleDbError(error, 'marking notification as read');
    }
}

export async function markAllNotificationsAsRead(userId: number): Promise<void> {
    try {
        await db.query('UPDATE notifications SET is_read = true WHERE user_id = $1 AND is_read = false', [userId]);
    } catch (error) {
        handleDbError(error, 'marking all notifications as read');
    }
}
