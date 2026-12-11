import { NextResponse } from "next/server";
import { db } from "@/lib/db";
export const dynamic = "force-dynamic";

/**
 * Bannières actives pour les applications mobiles (publique : aucune donnée personnelle).
 * ?platform=android|ios&version_code=N
 * - update : seulement si version_code publié > version installée
 * - agent_below : bannière sous le statut agent de l'accueil
 * - popup : annonces en fenêtre (fermables), à réafficher selon repeat_hours
 */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const platform = ["android", "ios"].includes(url.searchParams.get("platform") || "") ? url.searchParams.get("platform")! : "all";
    const installed = Number(url.searchParams.get("version_code")) || 0;
    const { rows } = await db.query(
      `SELECT id,placement,title,message,image_url,link_url,version_name,version_code,force_update,dismissible,repeat_hours,priority,ends_at
       FROM app_banners
       WHERE active AND (starts_at IS NULL OR starts_at<=NOW()) AND (ends_at IS NULL OR ends_at>NOW())
         AND (platform='all' OR platform=$1)
       ORDER BY priority DESC,id DESC LIMIT 30`,
      [platform],
    );
    const banners = rows.filter((b) => b.placement !== "update" || (b.version_code ?? 0) > installed);
    return NextResponse.json({ success: true, banners }, { headers: { "Cache-Control": "public, max-age=60" } });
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
