import { NextRequest, NextResponse } from 'next/server';
import dns from 'dns/promises';
import net from 'net';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';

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

/** Aperçu d'un lien partagé dans le chat : titre, image miniature, site (YouTube reconnu). */
export async function GET(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user?.id) return NextResponse.json({ success: false, error: 'Authentification requise' }, { status: 401 });
  try {
    const raw = request.nextUrl.searchParams.get('url') || '';
    const u = new URL(raw);
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error('bad');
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
