/**
 * MIROIR CARTE <-> PORTEFEUILLE CASHPAY
 * -------------------------------------
 * Principe : le portefeuille CashPay (wallets.balances) est LA source de vérité de l'utilisateur.
 * La carte FYATU (prépayée, seul modèle que FYATU propose) n'est qu'un reflet : on la remplit / la vide
 * automatiquement pour que son solde suive celui du portefeuille (dans la limite d'un plafond).
 *
 *  - Le portefeuille change (dépôt, transfert, facture...) -> un déclencheur SQL pose une demande dans
 *    card_sync_queue -> un petit travailleur (toutes les 5 s) compare et appelle FYATU fund / unload.
 *  - La carte paie chez un marchand -> FYATU nous envoie un webhook -> on débite le portefeuille du même
 *    montant (et on retire la même somme du solde « miroir » connu de la carte, donc aucun écart).
 *  - Remboursement / annulation -> on recrédite le portefeuille.
 * Aucune route « charger la carte » n'est exposée à l'utilisateur.
 */
import { db } from '@/lib/db';
import { getFYATUCard, fundFYATUCard, unloadFYATUCard, FYATUError } from '@/services/fyatu';
import { createNotification } from '@/lib/actions/notification.actions';

const CAP = Number(process.env.CARD_MIRROR_CAP || 500);            // plafond miroir par carte (devise de la carte)
const RESERVE = Number(process.env.CARD_MIRROR_RESERVE || 0);      // part du portefeuille jamais envoyée sur la carte
const MIN_STEP = Number(process.env.CARD_MIRROR_MIN_STEP || 1);    // on ne bouge pas la carte pour moins que ça
const r2 = (n: number) => Math.round(n * 100) / 100;

let schemaReady: Promise<void> | null = null;

/** Crée (si absent) tables, colonnes et déclencheur. Additif et idempotent. */
export function ensureCardMirrorSchema(): Promise<void> {
    if (!schemaReady) {
        schemaReady = (async () => {
            try {
                await db.query(`ALTER TABLE cards ADD COLUMN IF NOT EXISTS mirror_balance NUMERIC(14,2) NOT NULL DEFAULT 0`);
                await db.query(`ALTER TABLE cards ADD COLUMN IF NOT EXISTS mirror_checked_at TIMESTAMPTZ`);
                await db.query(`CREATE TABLE IF NOT EXISTS card_sync_queue (
                    user_id INTEGER NOT NULL, currency TEXT NOT NULL,
                    requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), not_before TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    PRIMARY KEY (user_id, currency))`);
                await db.query(`CREATE TABLE IF NOT EXISTS card_mirror_ops (
                    id BIGSERIAL PRIMARY KEY, card_id INTEGER NOT NULL, provider_card_id TEXT, user_id INTEGER NOT NULL,
                    currency TEXT NOT NULL, kind TEXT NOT NULL, amount NUMERIC(14,2) NOT NULL,
                    reference TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'PENDING', error TEXT,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
                await db.query(`CREATE TABLE IF NOT EXISTS card_mirror_events (
                    event_key TEXT PRIMARY KEY, event TEXT, payload JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
                await db.query(`CREATE TABLE IF NOT EXISTS card_mirror_drift (
                    id BIGSERIAL PRIMARY KEY, user_id INTEGER, card_id INTEGER, kind TEXT, amount NUMERIC(14,2), note TEXT,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
                await db.query(`CREATE OR REPLACE FUNCTION card_mirror_enqueue() RETURNS trigger AS $$
                    DECLARE k text;
                    BEGIN
                      IF NEW.user_id IS NULL THEN RETURN NEW; END IF;
                      IF NOT EXISTS (SELECT 1 FROM cards c WHERE c.user_id = NEW.user_id AND c.card_provider_id IS NOT NULL) THEN RETURN NEW; END IF;
                      FOR k IN SELECT key FROM jsonb_each(COALESCE(NEW.balances::jsonb, '{}'::jsonb)) WHERE key IN ('USD','EUR') LOOP
                        IF COALESCE((NEW.balances::jsonb->>k)::numeric,0) IS DISTINCT FROM COALESCE((OLD.balances::jsonb->>k)::numeric,0) THEN
                          INSERT INTO card_sync_queue(user_id, currency, requested_at, not_before) VALUES (NEW.user_id, k, NOW(), NOW())
                          ON CONFLICT (user_id, currency) DO UPDATE SET requested_at = NOW(), not_before = NOW();
                        END IF;
                      END LOOP;
                      RETURN NEW;
                    END $$ LANGUAGE plpgsql`);
                await db.query(`DROP TRIGGER IF EXISTS trg_card_mirror_enqueue ON wallets`);
                await db.query(`CREATE TRIGGER trg_card_mirror_enqueue AFTER UPDATE OF balances ON wallets
                    FOR EACH ROW WHEN (OLD.balances::text IS DISTINCT FROM NEW.balances::text) EXECUTE FUNCTION card_mirror_enqueue()`);
            } catch (e) {
                console.error('[card-mirror] schema', e);
                schemaReady = null;
            }
        })();
    }
    return schemaReady;
}

export async function enqueueCardMirror(userId: number, currency: string, delaySeconds = 0) {
    await ensureCardMirrorSchema();
    await db.query(
        `INSERT INTO card_sync_queue(user_id, currency, requested_at, not_before) VALUES ($1,$2,NOW(), NOW() + ($3 || ' seconds')::interval)
         ON CONFLICT (user_id, currency) DO UPDATE SET requested_at = NOW(), not_before = EXCLUDED.not_before`,
        [userId, currency.toUpperCase(), String(delaySeconds)]
    );
}

async function walletBalance(userId: number, currency: string, client: any = db): Promise<number> {
    const { rows } = await client.query(
        `SELECT w.balances FROM wallets w JOIN users u ON u.id = w.user_id
         WHERE w.user_id = $1 ORDER BY (w.id_wallet = u.id_wallet) DESC NULLS LAST LIMIT 1`, [userId]);
    if (!rows.length) return 0;
    const b = typeof rows[0].balances === 'string' ? JSON.parse(rows[0].balances) : (rows[0].balances || {});
    return Number(b[currency.toUpperCase()] || 0);
}

function pickBalance(card: any): number | null {
    for (const k of ['balance', 'availableBalance', 'cardBalance', 'currentBalance']) {
        const v = card?.[k];
        if (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v))) return Number(v);
    }
    return null;
}

/** La carte qui reflète le portefeuille : la carte active principale de la devise (une seule, pour ne jamais compter l'argent deux fois). */
async function mirrorCardFor(userId: number, currency: string) {
    const { rows } = await db.query(
        `SELECT * FROM cards WHERE user_id = $1 AND card_provider_id IS NOT NULL AND LOWER(currency) = LOWER($2)
           AND LOWER(COALESCE(status,'')) = 'active'
         ORDER BY is_primary DESC NULLS LAST, created_at DESC LIMIT 1`, [userId, currency]);
    return rows[0] || null;
}

/** Contrôle de cohérence avec FYATU : si le solde réel de la carte diffère de ce que nous croyons, on le note et on s'aligne. */
async function reconcile(card: any) {
    const last = card.mirror_checked_at ? new Date(card.mirror_checked_at).getTime() : 0;
    if (Date.now() - last < 60_000) return Number(card.mirror_balance);
    await db.query(`UPDATE card_mirror_ops SET status='UNKNOWN', updated_at=NOW() WHERE card_id=$1 AND status='PENDING' AND created_at < NOW() - INTERVAL '10 minutes'`, [card.id]);
    await db.query(`UPDATE cards SET mirror_checked_at = NOW() WHERE id = $1`, [card.id]);
    const { rows: pend } = await db.query(`SELECT 1 FROM card_mirror_ops WHERE card_id=$1 AND status='PENDING' LIMIT 1`, [card.id]);
    if (pend.length) return Number(card.mirror_balance);
    try {
        const api = pickBalance(await getFYATUCard(card.card_provider_id));
        if (api !== null && Math.abs(api - Number(card.mirror_balance)) >= 0.01) {
            await db.query(`INSERT INTO card_mirror_drift(user_id, card_id, kind, amount, note) VALUES ($1,$2,'ledger_vs_provider',$3,$4)`,
                [card.user_id, card.id, r2(api - Number(card.mirror_balance)), `connu=${card.mirror_balance} fyatu=${api}`]);
            await db.query(`UPDATE cards SET mirror_balance = $2 WHERE id = $1`, [card.id, r2(api)]);
            return r2(api);
        }
    } catch { /* solde illisible : on garde notre registre */ }
    return Number(card.mirror_balance);
}

/** Aligne la carte sur le portefeuille. Retourne un petit statut lisible dans les journaux. */
export async function syncUserCard(userId: number, currency: string): Promise<string> {
    await ensureCardMirrorSchema();
    const card = await mirrorCardFor(userId, currency);
    if (!card) return 'no-card';
    const { rows: pending } = await db.query(
        `SELECT 1 FROM card_mirror_ops WHERE card_id=$1 AND status='PENDING' AND created_at > NOW() - INTERVAL '10 minutes' LIMIT 1`, [card.id]);
    if (pending.length) return 'pending';

    const known = await reconcile(card);
    const total = await walletBalance(userId, currency);
    const target = r2(Math.max(0, Math.min(total - RESERVE, CAP)));
    const delta = r2(target - known);
    if (Math.abs(delta) < 0.01) return 'ok';
    if (Math.abs(delta) < MIN_STEP && target > 0) return 'small';

    const kind = delta > 0 ? 'fund' : 'unload';
    const amount = Math.abs(delta);
    const reference = `mir_${card.id}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    await db.query(
        `INSERT INTO card_mirror_ops(card_id, provider_card_id, user_id, currency, kind, amount, reference) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [card.id, card.card_provider_id, userId, currency.toUpperCase(), kind, amount, reference]);
    try {
        if (kind === 'fund') await fundFYATUCard(card.card_provider_id, amount, reference);
        else await unloadFYATUCard(card.card_provider_id, amount, reference);
        return `${kind}-sent`;
    } catch (e: any) {
        const code = e instanceof FYATUError ? e.errorCode : 'ERR';
        const status = e instanceof FYATUError ? e.status : 500;
        await db.query(`UPDATE card_mirror_ops SET status='FAILED', error=$2, updated_at=NOW() WHERE reference=$1`, [reference, `${code}: ${e?.message || ''}`.slice(0, 500)]);
        console.error('[card-mirror] FYATU', kind, amount, code, e?.message);
        const transient = status >= 500 || status === 429 || ['RATE_LIMIT_EXCEEDED', 'CARD_FUNDING_UNAVAILABLE', 'CARD_WITHDRAWAL_UNAVAILABLE', 'FYATU_NETWORK_ERROR'].includes(code);
        if (transient) await enqueueCardMirror(userId, currency, 30);
        else if (code === 'INSUFFICIENT_PROGRAM_BALANCE') { console.error('[card-mirror] ALERTE : float FYATU insuffisant'); await enqueueCardMirror(userId, currency, 300); }
        return `${kind}-failed:${code}`;
    }
}

/** Traite les demandes en attente (appelé toutes les 5 s par le travailleur et à chaque webhook). */
export async function processCardMirrorQueue(limit = 10): Promise<number> {
    await ensureCardMirrorSchema();
    const { rows } = await db.query(
        `DELETE FROM card_sync_queue WHERE (user_id, currency) IN (
            SELECT user_id, currency FROM card_sync_queue WHERE not_before <= NOW() ORDER BY requested_at LIMIT $1 FOR UPDATE SKIP LOCKED)
         RETURNING user_id, currency`, [limit]);
    for (const r of rows) {
        try { await syncUserCard(Number(r.user_id), r.currency); } catch (e) { console.error('[card-mirror] sync', e); }
    }
    return rows.length;
}

let timer: NodeJS.Timeout | null = null;
/** Démarre le travailleur une seule fois par processus. */
export function startCardMirrorWorker() {
    if (timer) return;
    timer = setInterval(() => { processCardMirrorQueue().catch(e => console.error('[card-mirror] worker', e)); }, 5000);
    (timer as any).unref?.();
}

// ---------------------------------------------------------------------------------------------
// Webhooks FYATU
// ---------------------------------------------------------------------------------------------
const norm = (e: string) => String(e || '').trim().toLowerCase().replace(/_/g, '.');

async function creditOrDebitWallet(client: any, userId: number, currency: string, amount: number, sign: 1 | -1) {
    const cur = currency.toUpperCase();
    const { rows } = await client.query(
        `SELECT w.id, w.balances FROM wallets w JOIN users u ON u.id = w.user_id WHERE w.user_id = $1
         ORDER BY (w.id_wallet = u.id_wallet) DESC NULLS LAST LIMIT 1 FOR UPDATE OF w`, [userId]);
    if (!rows.length) return { applied: 0, shortfall: amount, newBalance: 0 };
    const b = typeof rows[0].balances === 'string' ? JSON.parse(rows[0].balances) : (rows[0].balances || {});
    const current = Number(b[cur] || 0);
    const applied = sign === -1 ? Math.min(amount, Math.max(current, 0)) : amount;
    const newBalance = r2(current + sign * applied);
    await client.query(
        `UPDATE wallets SET balances = jsonb_set(COALESCE(balances::jsonb,'{}'::jsonb), ARRAY[$2::text], to_jsonb($3::numeric), true) WHERE id = $1`,
        [rows[0].id, cur, newBalance]);
    return { applied: r2(applied), shortfall: r2(amount - applied), newBalance };
}

async function recordCardTransaction(client: any, userId: number, typeCode: string, amount: number, currency: string, description: string, meta: any) {
    const { rows: u } = await client.query('SELECT id_wallet FROM users WHERE id = $1', [userId]);
    const ref = `${typeCode}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
    await client.query(
        `INSERT INTO transactions (reference_code, type_code, status, amount, currency, fee, description, sender_id, receiver_id, sender_wallet_id, receiver_wallet_id, metadata)
         VALUES ($1,$2,'Completed',$3,$4,0,$5,$6,$6,$7,$7,$8::jsonb)`,
        [ref, typeCode, amount, currency.toUpperCase(), description, userId, u[0]?.id_wallet || null, JSON.stringify(meta)]);
}

export async function handleFyatuEvent(body: any): Promise<{ ok: boolean; duplicate?: boolean; ignored?: boolean }> {
    await ensureCardMirrorSchema();
    const event = norm(body?.event || body?.type);
    const data = body?.data || {};
    const key = String(body?.eventId || `${event}:${data.reference || data.ledgerTransactionId || data.cardId}:${data.timestamp || ''}`);
    const client = await db.getConnection();
    const notify: Array<() => Promise<void>> = [];
    let enqueueFor: { userId: number; currency: string } | null = null;
    try {
        await client.query('BEGIN');
        const ins = await client.query(`INSERT INTO card_mirror_events(event_key, event, payload) VALUES ($1,$2,$3::jsonb) ON CONFLICT DO NOTHING RETURNING event_key`, [key, event, JSON.stringify(body)]);
        if (!ins.rows.length) { await client.query('ROLLBACK'); return { ok: true, duplicate: true }; }

        const { rows: cards } = data.cardId ? await client.query(`SELECT * FROM cards WHERE card_provider_id = $1 LIMIT 1 FOR UPDATE`, [String(data.cardId)]) : { rows: [] as any[] };
        const card = cards[0];
        if (!card) { await client.query('COMMIT'); return { ok: true, ignored: true }; }
        const userId = Number(card.user_id);
        const currency = String(data.currency || card.currency || 'USD').toUpperCase();
        const amount = r2(Number(data.amount || 0));
        enqueueFor = { userId, currency };

        switch (event) {
            case 'card.funded':
            case 'card.fund.succeeded': {
                const op = await client.query(`UPDATE card_mirror_ops SET status='DONE', updated_at=NOW() WHERE reference=$1 AND status IN ('PENDING','UNKNOWN') RETURNING id`, [data.reference || '']);
                if (!op.rows.length) await client.query(`INSERT INTO card_mirror_drift(user_id, card_id, kind, amount, note) VALUES ($1,$2,'external_fund',$3,$4)`, [userId, card.id, amount, 'financement hors miroir']);
                await client.query(`UPDATE cards SET mirror_balance = mirror_balance + $2 WHERE id = $1`, [card.id, amount]);
                break;
            }
            case 'card.unloaded': {
                const op = await client.query(`UPDATE card_mirror_ops SET status='DONE', updated_at=NOW() WHERE reference=$1 AND status IN ('PENDING','UNKNOWN') RETURNING id`, [data.reference || '']);
                if (!op.rows.length) await client.query(`INSERT INTO card_mirror_drift(user_id, card_id, kind, amount, note) VALUES ($1,$2,'external_unload',$3,$4)`, [userId, card.id, amount, 'retrait hors miroir']);
                await client.query(`UPDATE cards SET mirror_balance = GREATEST(mirror_balance - $2, 0) WHERE id = $1`, [card.id, amount]);
                break;
            }
            case 'card.fund.failed':
            case 'card.unload.failed':
                await client.query(`UPDATE card_mirror_ops SET status='FAILED', error=$2, updated_at=NOW() WHERE reference=$1`, [data.reference || '', String(data.error || '').slice(0, 500)]);
                enqueueFor = null; // on évite de boucler : la prochaine variation du portefeuille relancera
                break;
            case 'card.transaction.approved':
            case 'transaction.processed': {
                const st = String(data.status || 'APPROVED').toUpperCase();
                if (!['APPROVED', 'COMPLETED', 'PROCESSED', 'SUCCESS', 'SUCCEEDED'].includes(st)) break;
                const merchant = data.merchant?.name || data.merchantName || 'un marchand';
                const w = await creditOrDebitWallet(client, userId, currency, amount, -1);
                const after = Number(data.cardBalanceAfter);
                if (Number.isFinite(after) && data.cardBalanceAfter !== null && data.cardBalanceAfter !== undefined) await client.query(`UPDATE cards SET mirror_balance = $2 WHERE id = $1`, [card.id, r2(Math.max(after, 0))]);
                else await client.query(`UPDATE cards SET mirror_balance = GREATEST(mirror_balance - $2, 0) WHERE id = $1`, [card.id, amount]);
                if (w.shortfall > 0) await client.query(`INSERT INTO card_mirror_drift(user_id, card_id, kind, amount, note) VALUES ($1,$2,'wallet_shortfall',$3,$4)`, [userId, card.id, w.shortfall, `paiement ${amount} ${currency}, portefeuille insuffisant`]);
                await recordCardTransaction(client, userId, 'CARD_PAY', amount, currency, `Paiement carte ${String(card.brand || '').toUpperCase()} - ${merchant}`.trim(), { provider: 'FYATU', card_id: card.id, reference: data.reference, merchant });
                notify.push(() => createNotification(userId, 'Paiement par carte', `Paiement de ${amount.toFixed(2)} ${currency} chez ${merchant}. Nouveau solde : ${w.newBalance.toFixed(2)} ${currency}.`));
                break;
            }
            case 'card.transaction.reversed':
            case 'card.transaction.refunded': {
                const w = await creditOrDebitWallet(client, userId, currency, amount, +1);
                await client.query(`UPDATE cards SET mirror_balance = mirror_balance + $2 WHERE id = $1`, [card.id, amount]);
                await recordCardTransaction(client, userId, 'CARD_REFUND', amount, currency, 'Remboursement carte', { provider: 'FYATU', card_id: card.id, reference: data.reference, original: data.originalReference });
                notify.push(() => createNotification(userId, 'Remboursement carte', `Votre portefeuille a été recrédité de ${amount.toFixed(2)} ${currency}. Nouveau solde : ${w.newBalance.toFixed(2)} ${currency}.`));
                break;
            }
            case 'card.transaction.declined':
                notify.push(() => createNotification(userId, 'Paiement refusé', `Un paiement par carte de ${amount.toFixed(2)} ${currency} a été refusé.`));
                enqueueFor = null;
                break;
            case 'card.frozen':
                await client.query(`UPDATE cards SET status='inactive' WHERE id=$1`, [card.id]); enqueueFor = null; break;
            case 'card.unfrozen':
                await client.query(`UPDATE cards SET status='active' WHERE id=$1`, [card.id]); break;
            case 'card.terminated':
                await client.query(`UPDATE cards SET status='cancelled', mirror_balance=0 WHERE id=$1`, [card.id]); enqueueFor = null; break;
            default:
                enqueueFor = null;
        }
        await client.query('COMMIT');
    } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
    } finally {
        client.release();
    }
    for (const n of notify) await n().catch(() => {});
    if (enqueueFor) await enqueueCardMirror(enqueueFor.userId, enqueueFor.currency, 1).catch(() => {});
    return { ok: true };
}
