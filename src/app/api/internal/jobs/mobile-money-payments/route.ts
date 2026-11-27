import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { reconcileWonyaPaymentById, reconcileWonyaTransactions } from '@/lib/payments/wonya';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
    const expected = Buffer.from(process.env.INTERNAL_JOB_SECRET || '');
    const provided = Buffer.from(request.headers.get('x-internal-job-secret') || '');
    if (!expected.length || expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const id = request.nextUrl.searchParams.get('id');
    if (id !== null && !/^\d{12}$/.test(id)) {
        return NextResponse.json({ error: 'Identifiant Wonya invalide.' }, { status: 400 });
    }

    try {
        if (id) {
            const result = await reconcileWonyaPaymentById(id);
            return result ? NextResponse.json(result) : NextResponse.json({ error: 'Transaction introuvable.' }, { status: 404 });
        }
        return NextResponse.json(await reconcileWonyaTransactions());
    } catch {
        return NextResponse.json({ error: 'Rapprochement Wonya indisponible.' }, { status: 502 });
    }
}
