import { NextResponse } from "next/server";
import crypto from "crypto";
import { db } from "@/lib/db";
export const dynamic = "force-dynamic";

/**
 * Bannières actives pour les applications mobiles (publique : aucune donnée personnelle).
 * ?platform=android|ios&version_code=N
 * - update : seulement si version_code publié > version installée
 * - agent_below : bannière sous le statut agent de l'accueil
 * - popup : annonces en fenêtre (fermables), à réafficher selon repeat_hours
 */
let lastExpiry = 0;
export async function GET(request: Request) {
  try {
    // Les bannières dont la fin est passée sont désactivées automatiquement (au plus une fois par minute).
    if (Date.now() - lastExpiry > 60_000) {
      lastExpiry = Date.now();
      await db.query("UPDATE app_banners SET active=false,updated_at=NOW() WHERE active AND ends_at IS NOT NULL AND ends_at<=NOW()").catch(() => {});
    }
    const url = new URL(request.url);
    const platform = ["android", "ios"].includes(url.searchParams.get("platform") || "") ? url.searchParams.get("platform")! : "all";
    const installed = Number(url.searchParams.get("version_code")) || 0;
    const { rows } = await db.query(
      `SELECT id,placement,title,message,media_type,image_url,video_url,link_url,version_name,version_code,force_update,dismissible,repeat_hours,priority,ends_at,notify,title_en,message_en
       FROM app_banners
       WHERE active AND (starts_at IS NULL OR starts_at<=NOW()) AND (ends_at IS NULL OR ends_at>NOW())
         AND (platform='all' OR platform=$1)
       ORDER BY priority DESC,id DESC LIMIT 30`,
      [platform],
    );
    // Annonce liée à une version : masquée dès que la version installée est égale ou plus récente.
    // Référence = code de version ; à défaut, le nom de version.
    const installedName = (url.searchParams.get("version_name") || "").trim();
    const nums = (v: string) => (v.match(/\d+/g) || []).map(Number);
    const cmp = (x: string, y: string) => {
      const a = nums(x), b = nums(y);
      for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d; }
      return 0;
    };
    const upToDate = (b: any) => {
      const vn = String(b.version_name || "").trim();
      const vc = Number(b.version_code) || 0;
      // Le code de version (toujours croissant) fait foi ; le nom n'est qu'un repli (les noms ont été remis à 1.x).
      if (vc > 0 && installed > 0) return installed >= vc;
      if (vn && installedName) return cmp(installedName, vn) >= 0;
      return false;
    };
    const banners = rows.filter((b) => !upToDate(b));
    // Actualités publiées sur l'application main (flux lu par l'app pour les notifications en arrière-plan)
    let news: any[] = [];
    try {
      const n = await db.query(
        `SELECT id,slug,title,excerpt,cover_url,publish_at FROM main_articles
         WHERE status='published' AND publish_at<=NOW() AND publish_at>NOW()-INTERVAL '14 days'
         ORDER BY publish_at DESC,id DESC LIMIT 10`,
      );
      news = n.rows.map((r) => ({ id: r.id, title: r.title, excerpt: r.excerpt, cover_url: r.cover_url, publish_at: r.publish_at, url: "https://cashpay-all.com/article.html?slug=" + encodeURIComponent(r.slug) }));
    } catch {}
    const payload = JSON.stringify({ success: true, banners, news });
    const etag = '"' + crypto.createHash("sha1").update(payload).digest("hex").slice(0, 16) + '"';
    if (request.headers.get("if-none-match") === etag)
      return new NextResponse(null, { status: 304, headers: { ETag: etag, "Cache-Control": "public, max-age=120" } });
    return new NextResponse(payload, { headers: { "Content-Type": "application/json", ETag: etag, "Cache-Control": "public, max-age=120" } });
  } catch {
    return NextResponse.json({ success: true, banners: [] });
  }
}

/** Compte un clic (anonyme). */
export async function POST(request: Request) {
  try {
    const { id } = await request.json();
    if (Number.isSafeInteger(Number(id))) await db.query("UPDATE app_banners SET clicks=clicks+1 WHERE id=$1", [Number(id)]);
  } catch {}
  return NextResponse.json({ success: true });
}
