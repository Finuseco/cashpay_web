import { db } from '@/lib/db';

export const REL_KINDS = ['couple', 'fiances', 'friend', 'family'] as const;
export type RelKind = (typeof REL_KINDS)[number];
export const EXCLUSIVE: RelKind[] = ['couple', 'fiances'];
export const KIND_LABEL: Record<string, string> = { couple: 'en couple', fiances: 'fiancé(e)', friend: 'ami(e)', family: 'famille' };

export function relFail(e: any) {
  const msg = String(e?.message || '');
  if (/user_relationships|relation .* does not exist/i.test(msg)) return 'Ce service est momentanément indisponible. Réessayez dans quelques instants.';
  return 'Action impossible pour le moment.';
}

/** Relation exclusive (couple / fiançailles) acceptée d'un utilisateur, ou null. */
export async function getBusy(userId: number) {
  const { rows } = await db.query(
    `SELECT r.id, r.kind, CASE WHEN r.requester_id=$1 THEN r.target_id ELSE r.requester_id END AS other_id,
            u.full_name AS other_name, u.profile_photo AS other_photo
       FROM user_relationships r
       JOIN users u ON u.id = CASE WHEN r.requester_id=$1 THEN r.target_id ELSE r.requester_id END
      WHERE (r.requester_id=$1 OR r.target_id=$1) AND r.status='accepted' AND r.kind IN ('couple','fiances')
      LIMIT 1`,
    [userId]
  );
  return rows[0] || null;
}
