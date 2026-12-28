import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/actions/user.actions";
import { db } from "@/lib/db";
import { BANNER_PLACEMENTS, cleanLink, saveBannerImage } from "@/lib/banners";
export const dynamic = "force-dynamic";

async function admin() {
  const user = await getAuthenticatedUser();
  if (!user || user.role !== "Admin") throw Error("Session Admin requise.");
  return user;
}
const fail = (e: any, status = 400) => NextResponse.json({ success: false, error: e.message }, { status });
const date = (v: unknown) => { const s = String(v ?? "").trim(); if (!s) return null; const d = new Date(s); if (isNaN(+d)) throw Error("Date invalide."); return d.toISOString(); };

export async function GET() {
  try {
    await admin();
    const { rows } = await db.query("SELECT * FROM app_banners ORDER BY active DESC, priority DESC, id DESC LIMIT 200");
    return NextResponse.json({ success: true, banners: rows }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e: any) { return fail(e, 403); }
}

/** Création ou modification (id présent) ; actions : toggle, delete. */
export async function POST(request: Request) {
  let user;
  try { user = await admin(); } catch (e: any) { return fail(e, 403); }
  try {
    const b = await request.json();
    const id = b.id ? Number(b.id) : null;
    if (b.action === "delete" || b.action === "toggle") {
      if (!id) throw Error("Identifiant manquant.");
      if (b.action === "delete") await db.query("DELETE FROM app_banners WHERE id=$1", [id]);
      else await db.query("UPDATE app_banners SET active=NOT active,updated_at=NOW() WHERE id=$1", [id]);
      return NextResponse.json({ success: true });
    }
    if (!BANNER_PLACEMENTS.includes(b.placement)) throw Error("Emplacement invalide.");
    const platform = ["all", "android", "ios"].includes(b.platform) ? b.platform : "all";
    const mediaType = b.media_type === "video" ? "video" : "image";
    let image = String(b.image_url ?? "").trim() || null;
    const video = mediaType === "video" ? cleanLink(b.video_url) : null;
    if (b.image_data) image = await saveBannerImage(String(b.image_data));
    if (image) image = cleanLink(image);
    const link = cleanLink(b.link_url);
    if (b.placement === "update") {
      if (!Number(b.version_code)) throw Error("Code de version requis pour une mise à jour.");
      if (!link) throw Error("Lien de téléchargement requis pour une mise à jour.");
    } else if (mediaType === "video" ? !video : !image) throw Error(mediaType === "video" ? "Une vidéo (MP4/WebM) est requise." : "Une image (PNG/JPG) est requise.");
    // Durée d'affichage : « N heures » à partir du début (ou de maintenant) → la fin est calculée ici, la bannière s'arrête seule.
    let endsAt = date(b.ends_at);
    const durationH = Math.min(24 * 365, Math.max(0, Number(b.duration_hours) || 0));
    if (!endsAt && durationH > 0) {
      const startIso = date(b.starts_at);
      const base = startIso ? new Date(startIso) : new Date();
      endsAt = new Date(base.getTime() + durationH * 3600 * 1000).toISOString();
    }
    const v = [b.placement, String(b.title ?? "").trim().slice(0, 120) || null, String(b.message ?? "").trim().slice(0, 500) || null,
      image, link, platform, String(b.version_name ?? "").trim().slice(0, 30) || null, Number(b.version_code) || null,
      !!b.force_update, b.dismissible === false ? false : true, Math.min(720, Math.max(0, Number(b.repeat_hours) || 24)),
      Number(b.priority) || 0, b.active === false ? false : true, date(b.starts_at), endsAt, mediaType, video, b.notify === false ? false : true,
      String(b.title_en ?? "").trim().slice(0, 120) || null, String(b.message_en ?? "").trim().slice(0, 500) || null];
    if (id) {
      await db.query(
        `UPDATE app_banners SET placement=$1,title=$2,message=$3,image_url=COALESCE($4,image_url),link_url=$5,platform=$6,version_name=$7,version_code=$8,
         force_update=$9,dismissible=$10,repeat_hours=$11,priority=$12,active=$13,starts_at=$14,ends_at=$15,media_type=$16,video_url=$17,notify=$18,title_en=$19,message_en=$20,updated_at=NOW() WHERE id=$21`, [...v, id]);
      return NextResponse.json({ success: true, id });
    }
    const r = await db.query(
      `INSERT INTO app_banners (placement,title,message,image_url,link_url,platform,version_name,version_code,force_update,dismissible,repeat_hours,priority,active,starts_at,ends_at,media_type,video_url,notify,title_en,message_en,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING id`, [...v, Number(user.id)]);
    return NextResponse.json({ success: true, id: r.rows[0].id });
  } catch (e: any) { return fail(e); }
}
