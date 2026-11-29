import 'server-only';

const PAYMENTS_URL = 'https://api.wonyasoft.com/v1/payments';

export type WonyaRequest = {
    reference: string;
    amount: number;
    currency: 'CDF' | 'USD';
    type: 'C2B' | 'B2C';
    phoneNumber: string;
    description: string;
};

export type WonyaPayment = {
    id: string;
    merchantReference: string;
    amount: number;
    currency: string;
    kind: string;
    status: string;
    provider?: string;
    commission?: unknown;
};

export function wonyaConfigured() {
    return Boolean(process.env.WONYA_API_TOKEN?.trim());
}

export function congoleseMobileNumber(value: string) {
    const phone = value.replace(/[\s()-]/g, '').replace(/^(?:\+243|00243|243|0)/, '');
    return /^[89]\d{8}$/.test(phone) ? `0${phone}` : null;
}

export class WonyaHttpError extends Error {
    constructor(readonly status: number, readonly code: string) {
        super(`Wonya HTTP ${status} (${code})`);
    }
}

export class WonyaRejected extends WonyaHttpError {}

async function requestPayment(id?: string, payment?: WonyaRequest): Promise<WonyaPayment> {
    const token = process.env.WONYA_API_TOKEN?.trim();
    if (!token) throw new Error('Wonya Code est indisponible.');
    const response = await fetch(id ? `${PAYMENTS_URL}/${id}` : PAYMENTS_URL, {
        method: payment ? 'POST' : 'GET',
        headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            ...(payment && {
                'Content-Type': 'application/json',
                'Idempotency-Key': payment.reference,
            }),
        },
        body: payment ? JSON.stringify(payment) : undefined,
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
        const problem = await response.json().catch(() => null);
        const code = typeof problem?.code === 'string' && /^[a-z0-9_]{1,64}$/.test(problem.code)
            ? problem.code : 'unknown_error';
        if (payment && [400, 401, 403, 422].includes(response.status)) {
            throw new WonyaRejected(response.status, code);
        }
        throw new WonyaHttpError(response.status, code);
    }

    const result = await response.json() as WonyaPayment;
    if (typeof result?.id !== 'string' || !/^\d{12}$/.test(result.id) ||
        (id && result.id !== id) || typeof result.status !== 'string') {
        throw new Error('Réponse Wonya Code invalide.');
    }
    return result;
}

export function createWonyaPayment(payment: WonyaRequest) {
    return requestPayment(undefined, payment);
}

export function getWonyaPayment(id: string) {
    if (!/^\d{12}$/.test(id)) throw new Error('Identifiant Wonya invalide.');
    return requestPayment(id);
}
