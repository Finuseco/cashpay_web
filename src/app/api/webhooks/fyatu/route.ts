import { type NextRequest, NextResponse } from 'next/server';
import { validateWebhookSignature } from '@/services/fyatu';
import { handleFyatuEvent, startCardMirrorWorker } from '@/lib/card-mirror';

export const dynamic = 'force-dynamic';

/**
 * Webhook FYATU : reçoit les événements carte (financement, retrait, paiement, remboursement, gel...).
 * La signature se trouve dans le champ `sign` du corps : HMAC-SHA256 de `data`, clé FYATU_WEBHOOK_SECRET.
 */
export async function POST(request: NextRequest) {
    const secret = process.env.FYATU_WEBHOOK_SECRET;
    if (!secret) {
        console.error('[Fyatu Webhook] FYATU_WEBHOOK_SECRET manquant : événement refusé.');
        return new NextResponse('Service indisponible', { status: 503 });
    }
    const raw = await request.text();
    let body: any;
    try { body = JSON.parse(raw); } catch { return new NextResponse('Requête invalide', { status: 400 }); }

    const signature = String(body?.sign || request.headers.get('x-fyatu-signature') || request.headers.get('x-signature') || '');
    if (!(await validateWebhookSignature(raw, signature, secret))) {
        console.warn('[Fyatu Webhook] Signature invalide.');
        return new NextResponse('Signature invalide', { status: 401 });
    }
    try {
        startCardMirrorWorker();
        const result = await handleFyatuEvent(body);
        return NextResponse.json({ success: true, ...result });
    } catch (e) {
        console.error('[Fyatu Webhook] Erreur de traitement', e);
        return new NextResponse('Erreur', { status: 500 }); // FYATU réessaiera (1, 5 puis 15 min)
    }
}
