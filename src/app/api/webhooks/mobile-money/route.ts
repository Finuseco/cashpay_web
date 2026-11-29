import { isMobileMoneyReference } from '@/lib/payments/public-mobile-money';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { reconcileWonyaPaymentById } from '@/lib/payments/wonya';

export const runtime = 'nodejs';

const events = new Set(['payment.pending', 'payment.successful', 'payment.failed']);

export async function POST(request: NextRequest) {
    const secret = process.env.WONYA_WEBHOOK_SECRET?.trim();
    if (!secret) return NextResponse.json({ error: 'Webhook indisponible.' }, { status: 503 });

    const timestamp = request.headers.get('x-wonya-timestamp') || '';
    const signature = request.headers.get('x-wonya-signature') || '';
    const delivery = request.headers.get('x-wonya-delivery') || '';
    const event = request.headers.get('x-wonya-event') || '';
    if (!/^\d+$/.test(timestamp) || !delivery || !/^sha256=[A-Za-z0-9+/]{43}=$/.test(signature)) {
        return NextResponse.json({ error: 'Signature invalide.' }, { status: 401 });
    }

    const raw = Buffer.from(await request.arrayBuffer());
    const expected = createHmac('sha256', secret).update(timestamp + '\n').update(raw).digest();
    const provided = Buffer.from(signature.slice('sha256='.length), 'base64');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
        return NextResponse.json({ error: 'Signature invalide.' }, { status: 401 });
    }

    let payload;
    try {
        payload = JSON.parse(raw.toString('utf8'));
    } catch {
        return NextResponse.json({ error: 'JSON invalide.' }, { status: 400 });
    }

    // Les événements de test et les paiements d’une autre application n’affectent pas le ledger.
    if (!events.has(event)) return NextResponse.json({ received: true });

    const id = payload?.data?.id;
    const reference = payload?.data?.reference;
    if (payload?.event !== event || typeof id !== 'string' || !/^\d{12}$/.test(id) || typeof reference !== 'string') {
        return NextResponse.json({ error: 'Événement invalide.' }, { status: 400 });
    }
    if (!isMobileMoneyReference(reference)) return NextResponse.json({ received: true });

    try {
        const expectedStatus = event === 'payment.successful' ? 'successful'
            : event === 'payment.failed' ? 'failed' : undefined;
        const result = await reconcileWonyaPaymentById(id, reference, expectedStatus);
        if (!result) {
            console.warn('[Wonya] Callback sans demande locale', reference, event);
            return NextResponse.json({ error: 'Demande en attente de rapprochement.' }, { status: 503 });
        }
        if (result.status === 'Pending' && event !== 'payment.pending') {
            return NextResponse.json({ error: 'Statut final en attente.' }, { status: 503 });
        }
        console.info('[Wonya] Callback rapproché', reference, event, result.status);
        return NextResponse.json({ received: true });
    } catch {
        console.warn('[Wonya] Callback à rapprocher', reference, event);
        return NextResponse.json({ error: 'Rapprochement indisponible.' }, { status: 503 });
    }
}
