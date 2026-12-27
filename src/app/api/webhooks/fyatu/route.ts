import { type NextRequest, NextResponse } from 'next/server';
import { verifyFyatuWebhook } from '@/services/fyatu';
import { handleFyatuEvent, startCardMirrorWorker } from '@/lib/card-mirror';

export const dynamic = 'force-dynamic';

/**
 * Webhook FYATU (v3.20).
 * Signature : en-tête X-Fyatu-Signature "t=<secondes>,v1=<hex>" = HMAC-SHA256("<t>.<corps brut>"),
 * clé = hex(SHA-256(secret whsec_...)). Réponse attendue : 200 {"received":true} en moins de 30 s.
 */
export async function POST(request: NextRequest) {
    const secret = process.env.FYATU_WEBHOOK_SECRET || process.env.FYATU_WEBHOOK_SIGNING_SECRET;
    if (!secret) {
        console.error('[Fyatu Webhook] secret de signature manquant (FYATU_WEBHOOK_SECRET) : événement refusé.');
        return new NextResponse('Service indisponible', { status: 503 });
    }
    const raw = await request.text(); // corps brut, avant tout JSON.parse
    const sig = request.headers.get('x-fyatu-signature');
    if (!sig) return new NextResponse('Missing signature', { status: 400 });
    if (!verifyFyatuWebhook(raw, sig, secret)) {
        console.warn('[Fyatu Webhook] Signature invalide ou trop ancienne.');
        return new NextResponse('Invalid signature', { status: 401 });
    }
    let body: any;
    try { body = JSON.parse(raw); } catch { return new NextResponse('Requête invalide', { status: 400 }); }

    try {
        startCardMirrorWorker();
        // Sandbox et production partagent la même URL : on ignore un événement d'un autre environnement.
        const env = String(process.env.FYATU_ENVIRONMENT || '').toUpperCase();
        if (env && body?.environment && String(body.environment).toUpperCase() !== env) return NextResponse.json({ received: true, ignored: 'environment' });
        const result = await handleFyatuEvent(body);
        return NextResponse.json({ received: true, ...result });
    } catch (e) {
        console.error('[Fyatu Webhook] Erreur de traitement', e);
        return new NextResponse('Erreur', { status: 500 }); // FYATU réessaiera (5 min, 30 min, 2 h, 8 h, 24 h)
    }
}
