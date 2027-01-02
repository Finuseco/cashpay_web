import { routerScript } from '@/lib/wifi-hotspots';
export const dynamic = 'force-dynamic';
/** Appelée par le routeur MikroTik toutes les minutes (connexion sortante) : renvoie le script RouterOS à appliquer. */
export async function GET(_r: Request, { params }: { params: { token: string } }) {
  try {
    const script = /^[a-f0-9]{48}$/.test(params.token) ? await routerScript(params.token) : null;
    if (!script) return new Response('# inconnu\n', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    return new Response(script, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
  } catch (e) { console.error('[wifi sync]', e); return new Response('# indisponible\n', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } }); }
}
