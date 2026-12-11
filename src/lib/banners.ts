import fs from "fs/promises";
import path from "path";
import crypto from "crypto";

export const BANNER_PLACEMENTS = ["update", "agent_below", "popup"] as const;
const IMG_EXT: Record<string, string> = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif" };
const MAX_BYTES = 4 * 1024 * 1024;

export function cleanLink(v: unknown): string | null {
  const s = String(v ?? "").trim();
  if (!s) return null;
  if (!/^https?:\/\/[^\s]+$/i.test(s)) throw Error("Lien invalide : il doit commencer par http:// ou https://");
  return s.slice(0, 2000);
}

/** Enregistre une image reçue en data-URL (PNG/JPG/WEBP/GIF, 4 Mo max) et renvoie son URL publique. */
export async function saveBannerImage(dataUrl: string): Promise<string> {
  const m = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!m) throw Error("Image invalide (PNG, JPG, WEBP ou GIF).");
  const buf = Buffer.from(m[2].replace(/\s/g, ""), "base64");
  if (buf.length === 0 || buf.length > MAX_BYTES) throw Error("Image trop lourde (4 Mo maximum).");
  const dir = path.join(process.cwd(), "public", "images", "banners");
  await fs.mkdir(dir, { recursive: true });
  const name = `${crypto.randomUUID()}${IMG_EXT[m[1]]}`;
  await fs.writeFile(path.join(dir, name), buf);
  return `https://app.cashpay-all.com/images/banners/${name}`;
}
