import { db } from "@/lib/db";

let ready: Promise<void> | null = null;

/**
 * Cree (si absentes) les tables des interactions video : likes, commentaires, favoris.
 * Additif et idempotent : aucune donnee existante n'est modifiee. Evite les erreurs
 * quand la migration SQL n'a pas encore ete lancee en production.
 */
export function ensureVideoSocialTables(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      try {
        await db.query(`
          CREATE TABLE IF NOT EXISTS media_likes (
            id BIGSERIAL PRIMARY KEY,
            media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )`);
        await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS onchat_media_likes_identity ON media_likes(media_id, user_id)`).catch(() => {});
        await db.query(`
          CREATE TABLE IF NOT EXISTS media_comments (
            id BIGSERIAL PRIMARY KEY,
            media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id),
            content TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )`);
        await db.query(`CREATE INDEX IF NOT EXISTS onchat_media_comments_order ON media_comments(media_id, created_at DESC, id DESC)`).catch(() => {});
        await db.query(`
          CREATE TABLE IF NOT EXISTS onchat_video_favorites (
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY(user_id, media_id)
          )`);
      } catch (e) {
        console.error("[onchat-video-schema]", e);
        ready = null; // re-essayer a la prochaine requete
      }
    })();
  }
  return ready;
}
