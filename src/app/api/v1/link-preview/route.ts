import { NextRequest, NextResponse } from 'next/server';
import dns from 'dns/promises';
import net from 'net';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

function isPrivateIp(ip: string): boolean {
  if (net.isIPv6(ip)) return ip === '::1' || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80') || ip.startsWith('::ffff:127.') || ip.startsWith('::ffff:10.') || ip.startsWith('::ffff:192.168.');
  const p = ip.split('.').map(Number);
  return p[0] === 10 || p[0] === 127 || p[0] === 0 || (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168);
}

function meta(html: string, prop: string): string {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*>`, 'i');
  const tag = html.match(re)?.[0] || '';
  const c = tag.match(/content=["']([^"']*)["']/i)?.[1] || '';
  return c.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
}

function youtubeId(u: URL): string | null {
  const h = u.hostname.replace(/^www\./, '');
  if (h === 'youtu.be') return u.pathname.slice(1).split('/')[0] || null;
  if (h.endsWith('youtube.com')) {
    if (u.pathname === '/watch') return u.searchParams.get('v');
    const m = u.pathname.match(/^\/(shorts|embed|live)\/([\w-]{6,})/);
    if (m) return m[2];
  }
  return null;
}


const BASE = 'https://app.cashpay-all.com';
const abs = (v?: string | null) => (v ? (/^https?:\/\//i.test(v) ? v : BASE + (v.startsWith('/') ? v : '/' + v)) : null);
const firstImage = (raw: any): string | null => {
  try { const a = typeof raw === 'string' ? JSON.parse(raw) : raw; return Array.isArray(a) && a[0] ? String(a[0]) : null; } catch { return null; }
};

/** Liens de notre propre plateforme : lus directement en base (produit JoJo, vidéo OnChat, publication MonPays). */
async function internalPreview(u: URL) {
  const host = u.hostname.replace(/^www\./, '');
  if (!/(^|\.)cashpay-all\.com$/i.test(host)) return null;
  let m = u.pathname.match(/^\/shopping\/(\d+)\/?$/);
  if (m) {
    const { rows } = await db.query('SELECT id, name, description, images, selling_price FROM products WHERE id=$1', [m[1]]);
    const r = rows[0];
    if (!r) return null;
    return { kind: 'product', productId: String(r.id), title: r.name, description: String(r.description || '').slice(0, 200), image: abs(firstImage(r.images)), price: parseFloat(r.selling_price), currency: 'USD', site: 'JoJo Shopping' };
  }
  m = u.pathname.match(/^\/onchat\/videos\/(\d+)\/?$/);
  if (m) {
    const { rows } = await db.query('SELECT m.id, m.file_url, m.file_path, m.thumbnail_url, m.file_name, u.full_name FROM media m LEFT JOIN users u ON m.owner_type=\'user\' AND u.id=m.owner_id WHERE m.id=$1', [m[1]]);
    const r = rows[0];
    if (!r) return null;
    return { kind: 'video', title: r.full_name ? `Vidéo de ${r.full_name}` : 'Vidéo OnChat', image: abs(r.thumbnail_url) || `${BASE}/api/v1/media/videos/${r.id}/thumbnail`, videoUrl: abs(r.file_url || r.file_path), site: 'OnChat' };
  }
  m = u.pathname.match(/^\/monpays\/platform\/(\d+)\/?$/);
  if (m) {
    const { rows } = await db.query('SELECT p.content, p.media_url, mc.company_name FROM monpays_posts p JOIN monpays_companies mc ON mc.id=p.author_company_id WHERE p.id=$1', [m[1]]);
    const r = rows[0];
    if (!r) return null;
    const media = abs(r.media_url);
    const isVideo = !!media && /\.(mp4|webm|mov|m4v)(\?|$)/i.test(media);
    return { kind: isVideo ? 'video' : 'post', title: r.company_name, description: String(r.content || '').slice(0, 200), image: isVideo ? null : media, videoUrl: isVideo ? media : null, site: 'MonPays' };
  }
  return null;
}

/** Aperçu d'un lien partagé dans le chat : titre, image miniature, site (YouTube reconnu). */
const base0 = (u: URL) => ({ success: true, url: u.toString() });

export async function GET(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user?.id) return NextResponse.json({ success: false, error: 'Authentification requise' }, { status: 401 });
  try {
    const raw = request.nextUrl.searchParams.get('url') || '';
    const u = new URL(raw);
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error('bad');
    try { const internal = await internalPreview(u); if (internal) return NextResponse.json({ ...base0(u), ...internal }); } catch (e) { console.error('[link-preview internal]', e); }
    const yt = youtubeId(u);
    const base = { success: true, url: u.toString(), site: u.hostname.replace(/^www\./, '') };
    if (yt) {
      let title = 'Vidéo YouTube';
      try {
        const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(u.toString())}`, { signal: AbortSignal.timeout(4000) });
        if (r.ok) title = (await r.json()).title || title;
      } catch {}
      return NextResponse.json({ ...base, site: 'YouTube', title, image: `https://img.youtube.com/vi/${yt}/hqdefault.jpg`, youtubeId: yt });
    }
    const addrs = await dns.lookup(u.hostname, { all: true });
    if (!addrs.length || addrs.some(a => isPrivateIp(a.address))) throw new Error('private');
    const res = await fetch(u.toString(), { redirect: 'follow', signal: AbortSignal.timeout(5000), headers: { 'User-Agent': 'Mozilla/5.0 (compatible; CashPayBot/1.0)', Accept: 'text/html' } });
    const html = (await res.text()).slice(0, 300000);
    const title = meta(html, 'og:title') || html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() || u.hostname;
    let image = meta(html, 'og:image') || meta(html, 'twitter:image');
    if (image) { try { image = new URL(image, u).toString(); } catch { image = ''; } }
    return NextResponse.json({ ...base, title: title.slice(0, 200), description: meta(html, 'og:description').slice(0, 300), image: image || null, site: meta(html, 'og:site_name') || base.site });
  } catch {
    return NextResponse.json({ success: false, error: 'Aperçu indisponible' }, { status: 200 });
  }
}
