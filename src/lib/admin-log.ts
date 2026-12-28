import { db } from '@/lib/db';

let ready = false;
/** Journal des actions d'administration (qui a fait quoi, pour qui) — consultable par l'administrateur général. */
export async function logAdminAction(actorId: number, action: string, targetUserId: number | null, details: Record<string, unknown> = {}) {
  try {
    if (!ready) {
      await db.query(`CREATE TABLE IF NOT EXISTS admin_action_log (
        id BIGSERIAL PRIMARY KEY, actor_id INTEGER NOT NULL, action TEXT NOT NULL,
        target_user_id INTEGER, details JSONB, created_at TIMESTAMPTZ DEFAULT NOW())`);
      ready = true;
    }
    await db.query('INSERT INTO admin_action_log(actor_id, action, target_user_id, details) VALUES ($1,$2,$3,$4::jsonb)',
      [actorId, action, targetUserId, JSON.stringify(details)]);
  } catch (e) { console.error('[admin-log]', (e as any)?.message); }
}
