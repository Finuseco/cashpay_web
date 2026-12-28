import config from '@/config';
import crypto from 'crypto';

/** Fyatu CaaS v3.20 : clé API envoyée directement en « Bearer » (aucun jeton à demander). */
const { baseUrl, apiKey } = config.fyatu;

export class FYATUError extends Error {
    errorCode: string;
    status: number;
    constructor(message: string, errorCode = 'FYATU_ERROR', status = 500) {
        super(message);
        this.name = 'FYATUError';
        this.errorCode = errorCode;
        this.status = status;
    }
}

function unwrap<T = any>(payload: any): T {
    return payload?.data ?? payload;
}

function providerError(data: any, status: number): FYATUError {
    const fields = data?.error?.fields;
    const details = Array.isArray(fields)
        ? ` ${fields.map((d: any) => `${d.field || 'field'}: ${d.message || 'invalid'}`).join('; ')}`
        : (fields && typeof fields === 'object' ? ` ${Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join('; ')}` : '');
    return new FYATUError(
        `${data?.error?.detail || data?.message || data?.error?.message || (typeof data?.error === 'string' ? data.error : '') || 'Erreur API FYATU.'}${details}`,
        data?.error?.code || data?.code || 'FYATU_API_ERROR',
        status
    );
}

async function fyatuRequest(
    endpoint: string,
    method = 'GET',
    body?: any,
    options: { queryParams?: Record<string, any>; idempotencyKey?: string } = {}
): Promise<any> {
    if (!apiKey) {
        throw new FYATUError('Configuration FYATU manquante : clé API absente (FYATU_API_KEY).', 'FYATU_AUTH_CONFIG', 500);
    }
    let url = `${baseUrl}${endpoint}`;

    if (options.queryParams) {
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(options.queryParams)) {
            if (value !== undefined && value !== null) params.append(key, String(value));
        }
        const query = params.toString();
        if (query) url += `?${query}`;
    }

    const headers: Record<string, string> = {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json'
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.idempotencyKey) headers['Idempotency-Key'] = String(options.idempotencyKey).slice(0, 255);

    let response: Response;
    try {
        response = await fetch(url, {
            method,
            headers,
            body: body !== undefined ? JSON.stringify(body) : undefined,
            cache: 'no-store'
        });
    } catch (e: any) {
        throw new FYATUError(`Impossible de contacter l'API FYATU : ${e?.message || 'erreur réseau'}.`, 'FYATU_NETWORK_ERROR', 502);
    }

    if (response.status === 204) return { success: true };
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        console.error(`[Carte] FYATU ${method} ${endpoint} -> ${response.status} ${data?.error?.code || ''} ${data?.error?.detail || data?.message || ''}`);
        throw providerError(data, response.status);
    }
    return data;
}

/**
 * Signature des webhooks FYATU (v3.20) : en-tête `X-Fyatu-Signature: t=<secondes>,v1=<hex>`.
 * HMAC-SHA256 de `<t>.<corps brut>` ; la clé est hex(SHA-256(secret whsec_...)). Tolérance : 5 minutes.
 */
export function verifyFyatuWebhook(rawBody: string, signatureHeader: string, rawSecret: string, toleranceSeconds = 300): boolean {
    try {
        if (!rawBody || !signatureHeader || !rawSecret) return false;
        const parts = Object.fromEntries(signatureHeader.split(',').map(x => { const i = x.indexOf('='); return [x.slice(0, i).trim(), x.slice(i + 1).trim()]; }));
        if (!parts.t || !parts.v1) return false;
        if (Math.abs(Date.now() / 1000 - Number(parts.t)) > toleranceSeconds) return false;
        const key = crypto.createHash('sha256').update(rawSecret.trim(), 'utf8').digest('hex');
        const expected = crypto.createHmac('sha256', key).update(`${parts.t}.${rawBody}`, 'utf8').digest('hex');
        const a = Buffer.from(parts.v1, 'hex');
        const b = Buffer.from(expected, 'hex');
        return a.length === b.length && crypto.timingSafeEqual(a, b);
    } catch {
        return false;
    }
}

/** Ancienne signature (champ data signé). Conservée pour compatibilité ; le webhook utilise verifyFyatuWebhook. */
export async function validateWebhookSignature(payload: string, signature: string, webhookSecret?: string): Promise<boolean> {
    if (!webhookSecret || !signature) return false;
    try {
        let message = payload;
        const parsed = JSON.parse(payload);
        if (parsed && parsed.data !== undefined) message = JSON.stringify(parsed.data);
        const expected = crypto.createHmac('sha256', webhookSecret).update(message, 'utf8').digest('hex');
        const received = Buffer.from(signature.trim(), 'hex');
        const expectedBuffer = Buffer.from(expected, 'hex');
        return received.length === expectedBuffer.length && crypto.timingSafeEqual(received, expectedBuffer);
    } catch { return false; }
}

function firstDefined(obj: any, keys: string[]): any {
    for (const key of keys) if (obj?.[key] !== undefined && obj?.[key] !== null && obj?.[key] !== '') return obj[key];
    return undefined;
}

/** Données d'identité envoyées à Fyatu (déjà préparées par card.actions : codes pays ISO, pièce et URL publiques). */
export interface FyatuCardholderInput {
    externalId: string;
    firstName: string;
    lastName: string;
    middleName?: string;
    email: string;
    phone?: string;
    dateOfBirth: string;           // YYYY-MM-DD
    nationality: string;           // ISO 3166-1 alpha-2
    gender?: 'MALE' | 'FEMALE';
    address: { address: string; city: string; country: string; state?: string; postalCode?: string };
    kycDocument?: {
        documentType: 'PASSPORT' | 'NATIONAL_ID' | 'DRIVERS_LICENSE' | 'RESIDENCE_PERMIT';
        documentNumber: string; issuingCountry: string; issuingDate?: string; expiryDate?: string;
        frontUrl?: string; backUrl?: string; selfieUrl?: string;
    };
}

function cleanObject<T extends Record<string, any>>(o: T): T {
    return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')) as T;
}

function normalizeCardholder(c: any) {
    if (!c) return c;
    return { ...c, id: c.cardholderId || c.id };
}

/** Cherche un titulaire existant (même e-mail ou même externalId) quand Fyatu répond « e-mail déjà utilisé ». */
async function findCardholder(email: string, externalId: string) {
    for (let offset = 0; offset < 500; offset += 100) {
        const listed = await fyatuRequest('/cardholders', 'GET', undefined, { queryParams: { limit: 100, offset } });
        const rows: any[] = Array.isArray(listed?.data) ? listed.data : (listed?.data?.cardholders || []);
        const hit = rows.find((c: any) => String(c.externalId || '') === externalId || String(c.email || '').toLowerCase() === email.toLowerCase());
        if (hit) return normalizeCardholder(hit);
        if (!listed?.pagination?.hasMore) break;
    }
    return null;
}

/** Crée le titulaire Fyatu (ou retrouve le sien). Fyatu lance la vérification d'identité (KYC) à la création. */
export async function createFYATUCardholder(input: FyatuCardholderInput, idempotencyKey?: string) {
    const payload = cleanObject({
        externalId: input.externalId,
        firstName: input.firstName,
        lastName: input.lastName,
        middleName: input.middleName ? input.middleName.slice(0, 15) : undefined,
        email: input.email,
        phone: input.phone,
        dateOfBirth: input.dateOfBirth,
        nationality: input.nationality,
        gender: input.gender,
        address: cleanObject(input.address),
        kycDocument: input.kycDocument ? cleanObject(input.kycDocument) : undefined,
    });
    try {
        return normalizeCardholder(unwrap(await fyatuRequest('/cardholders', 'POST', payload, { idempotencyKey })));
    } catch (e: any) {
        if (e?.errorCode !== 'CARDHOLDER_EMAIL_EXISTS') throw e;
        const existing = await findCardholder(input.email, input.externalId);
        if (!existing?.id) throw e;
        return existing;
    }
}

/** Renvoie la pièce d'identité à Fyatu (nouvelle tentative de vérification). */
export async function submitFYATUCardholderKyc(cardholderId: string, kycDocument?: FyatuCardholderInput['kycDocument']) {
    return normalizeCardholder(unwrap(await fyatuRequest(`/cardholders/${cardholderId}/kyc`, 'POST',
        kycDocument ? { kycDocument: cleanObject({ documentType: kycDocument.documentType, documentNumber: kycDocument.documentNumber, issuingCountry: kycDocument.issuingCountry }) } : undefined)));
}

export async function getFYATUCardholder(cardholderId: string) {
    return normalizeCardholder(unwrap(await fyatuRequest(`/cardholders/${cardholderId}`)));
}

/** Attend (quelques secondes) que la vérification d'identité sortisse de l'état « en cours ». */
export async function waitFYATUKyc(cardholderId: string, maxMs = 12_000) {
    const started = Date.now();
    let ch = await getFYATUCardholder(cardholderId);
    while (['PENDING', 'UNSUBMITTED'].includes(String(ch?.kycStatus || '').toUpperCase()) && Date.now() - started < maxMs) {
        await new Promise(r => setTimeout(r, 1500));
        ch = await getFYATUCardholder(cardholderId);
    }
    return ch;
}

export async function transitionUserState(userToken: string, state: 'ACTIVE' | 'SUSPENDED' | 'CLOSED', reason = 'Status updated by CashPay Admin', reasonCode = '00') {
    // Conservé pour compatibilité d'import. Les états de cardholder FYATU v3 sont gérés via les endpoints cardholder.
    return { success: true, userToken, state, reason, reasonCode, providerManaged: false };
}

export async function getFYATUUser(userToken: string) {
    return getFYATUCardholder(userToken);
}

/**
 * Émet une carte virtuelle (POST /cards). `cardProductToken` = binId Fyatu.
 * `amount` = ouverture de la carte en dollars (amorce technique, reprise ensuite par le miroir).
 * L'émission peut être asynchrone : statut CREATING puis ACTIVE (webhook CARD_ISSUED).
 */
export async function issueFYATUCard(args: {
    userToken: string;
    cardProductToken: string;
    cardholderId?: string;
    amount?: number;
    name?: string;
}, idempotencyKey?: string) {
    const cardholderId = args.cardholderId;
    if (!cardholderId) throw new FYATUError('cardholderId FYATU requis pour créer la carte.', 'FYATU_CARDHOLDER_ID_MISSING', 400);
    const amount = Number(args.amount ?? config.fyatu.creationFloat ?? 5);
    if (!Number.isFinite(amount) || amount <= 0) throw new FYATUError('Montant d\'ouverture invalide.', 'FYATU_CARD_AMOUNT_INVALID', 400);

    const card = unwrap<any>(await fyatuRequest('/cards', 'POST', {
        cardholderId,
        binId: args.cardProductToken,
        amount,
        ...(args.name ? { customName: args.name.slice(0, 26) } : {})
    }, { idempotencyKey }));
    return { ...card, brand: card?.cardBrand || card?.brand, expiryDate: card?.expirationDate || card?.expiryDate };
}

/** FYATU v3 public ne documente pas la création directe d'une carte physique. */
export async function issuePhysicalCardToUser(): Promise<never> {
    throw new FYATUError('La création de carte physique n’est pas exposée par l’API FYATU v3 publique actuelle. La demande physique reste donc gérée par CashPay.', 'FYATU_PHYSICAL_CARD_NOT_SUPPORTED', 501);
}

export async function getFYATUCard(cardToken: string) {
    return unwrap(await fyatuRequest(`/cards/${cardToken}`));
}

/** Conservé pour compatibilité. Les métadonnées de nickname restent locales à CashPay. */
export async function updateFYATUCard(cardToken: string, data: any) {
    return { success: true, id: cardToken, metadata: data?.metadata || {}, providerManaged: false };
}

export async function transitionCardState(cardToken: string, state: 'ACTIVE' | 'SUSPENDED' | 'TERMINATED', reason = 'User requested', reasonCode = '00') {
    if (state === 'ACTIVE') return unwrap(await fyatuRequest(`/cards/${cardToken}/unfreeze`, 'POST'));
    if (state === 'SUSPENDED') return unwrap(await fyatuRequest(`/cards/${cardToken}/freeze`, 'POST'));
    if (state === 'TERMINATED') return unwrap(await fyatuRequest(`/cards/${cardToken}/terminate`, 'POST', { confirm: 'TERMINATE_CARD' }));
    throw new FYATUError(`État de carte non supporté : ${state}.`, 'FYATU_CARD_STATE_INVALID', 400);
}

/** v3.20 : GET /cards/{id} renvoie directement le numéro complet (pan) et le CVV. Jamais stockés chez nous. */
export async function getSensitiveCardData(cardToken: string) {
    const c = await getFYATUCard(cardToken);
    return { number: c?.pan ? String(c.pan) : '', cvv: c?.cvv ? String(c.cvv) : '', expiry: c?.expirationDate ? String(c.expirationDate) : '', status: c?.status };
}

/** FYATU v3 ne documente actuellement aucun endpoint public de définition du PIN. */
export async function setCardPin(): Promise<never> {
    throw new FYATUError('La définition du PIN n’est pas exposée par l’API FYATU v3 publique actuelle. Aucun endpoint PIN non documenté n’est appelé.', 'FYATU_PIN_NOT_SUPPORTED', 501);
}

export async function update3DSConfiguration(cardToken: string, active: boolean) {
    return { success: true, id: cardToken, active, providerManaged: false };
}

export async function getInAppProvisioningData(): Promise<never> {
    throw new FYATUError('Le provisioning Apple Pay / Google Pay n’est pas exposé dans les endpoints publics FYATU v3 consultés.', 'FYATU_PROVISIONING_NOT_SUPPORTED', 501);
}

export async function createBulkCardOrder(): Promise<never> {
    throw new FYATUError('Les commandes bulk ne font pas partie des endpoints publics FYATU v3 utilisés par CashPay.', 'FYATU_BULK_NOT_SUPPORTED', 501);
}

export async function getBulkCardOrder(): Promise<never> { throw new FYATUError('Bulk issuance non supporté par cette intégration FYATU v3.', 'FYATU_BULK_NOT_SUPPORTED', 501); }
export async function listBulkCardOrders(): Promise<never> { throw new FYATUError('Bulk issuance non supporté par cette intégration FYATU v3.', 'FYATU_BULK_NOT_SUPPORTED', 501); }

/** Compatibilité avec l'ancien nom : il retourne désormais les transactions FYATU v3. */
export async function getCardActivity(cardToken: string, count = 20) {
    return getCardTransactions(cardToken, { page: 1, limit: Math.min(Math.max(count, 1), 100) });
}

export async function getCardTransactions(cardToken: string, params: { page?: number; limit?: number; status?: string } = {}) {
    const data = unwrap<any>(await fyatuRequest(`/cards/${cardToken}/transactions`, 'GET', undefined, {
        queryParams: { page: params.page ?? 1, limit: Math.min(params.limit ?? 20, 100), ...(params.status ? { status: params.status } : {}) }
    }));
    return data;
}

export async function getCardActivityNetworkDetails(): Promise<never> {
    throw new FYATUError('Les network details de l’ancien fournisseur ne font pas partie de l’API FYATU v3.', 'FYATU_NETWORK_DETAILS_NOT_SUPPORTED', 501);
}

export async function getProgramFundingBalances() {
    return unwrap(await fyatuRequest('/account/balance'));
}

export function formatJitResponse(jitToken: string, approve: boolean, amount: number, memo?: string) {
    return {
        jit_funding: {
            token: jitToken,
            method: approve ? 'pgfs.authorization' : 'pgfs.decline',
            user_notified: true,
            memo: memo || (approve ? 'Approved by CashPay All' : 'Declined by CashPay All')
        },
        response: { code: approve ? '0000' : '1001', memo: approve ? 'Success' : 'Insufficient Funds', amount }
    };
}


/**
 * Miroir : alimente la carte depuis le float FYATU (le portefeuille CashPay n'est PAS débité ici).
 * `reference` sert de clé d'idempotence : la même référence ne peut jamais financer deux fois.
 */
export async function fundFYATUCard(cardId: string, amount: number, reference: string) {
    return unwrap(await fyatuRequest(`/cards/${cardId}/fund`, 'POST', { amount, reference }, { idempotencyKey: reference }));
}

/** Miroir : retire de l'argent de la carte vers le float FYATU. */
export async function unloadFYATUCard(cardId: string, amount: number, reference: string) {
    return unwrap(await fyatuRequest(`/cards/${cardId}/unload`, 'POST', { amount, reference }, { idempotencyKey: reference }));
}

/** Plafonds de dépense de la carte (montants en unités entières de devise). Certains BIN ne les gèrent pas (CARD_LIMITS_UNSUPPORTED). */
export async function setFYATUCardLimits(cardId: string, limits: { daily?: number; monthly?: number; perTransaction?: number }) {
    return unwrap(await fyatuRequest(`/cards/${cardId}/limits`, 'POST', limits));
}

export async function freezeFYATUCard(cardId: string) {
    return unwrap(await fyatuRequest(`/cards/${cardId}/freeze`, 'POST'));
}


/**
 * Choisit le BIN (binId) d'une carte virtuelle. L'API v3.20 n'a PAS de liste de BIN :
 * le binId se copie depuis la page du BIN dans le tableau de bord Fyatu et se règle dans src/config/index.ts (fyatu.bins).
 * En SANDBOX, si la marque demandée n'a pas de BIN, on prend le BIN de test disponible dans la même devise.
 */
export async function resolveFYATUBin(brand: string, currency: string): Promise<string | null> {
    const b = brand.toUpperCase();
    const c = currency.toUpperCase();
    const bins = ((config.fyatu as any).bins || {}) as Record<string, Record<string, string>>;
    const exact = String(bins[b]?.[c] || '').trim();
    if (exact) return exact;
    if (config.fyatu.environment === 'SANDBOX') {
        for (const brandKey of Object.keys(bins)) {
            const any = String(bins[brandKey]?.[c] || '').trim();
            if (any) return any;
        }
    }
    return null;
}


/** Contrôle de branchement (réservé à l'admin) : montre la vraie réponse de Fyatu, jamais montrée aux clients. */
export async function fyatuDiagnostics() {
    const steps: Array<{ step: string; ok: boolean; detail: string }> = [];
    const run = async (step: string, fn: () => Promise<any>) => {
        try { const r = await fn(); steps.push({ step, ok: true, detail: JSON.stringify(r?.data ?? r).slice(0, 300) }); }
        catch (e: any) { steps.push({ step, ok: false, detail: `${e?.status || ''} ${e?.errorCode || ''} ${e?.message || ''}`.trim() }); }
    };
    await run('ping', () => fyatuRequest('/ping'));
    await run('cardholders (scope cardholders:read)', () => fyatuRequest('/cardholders', 'GET', undefined, { queryParams: { limit: 1 } }));
    await run('cards (scope cards:read)', () => fyatuRequest('/cards', 'GET', undefined, { queryParams: { limit: 1 } }));
    return {
        environment: config.fyatu.environment,
        baseUrl: config.fyatu.baseUrl,
        apiKey: apiKey ? `présente (${apiKey.length} caractères, début ${apiKey.slice(0, 4)}…)` : 'ABSENTE',
        bins: (config.fyatu as any).bins,
        steps,
    };
}
