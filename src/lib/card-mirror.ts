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
import { getFYATUCard, fundFYATUCard, unloadFYATUCard, freezeFYATUCard, setFYATUCardLimits, FYATUError } from '@/services/fyatu';
import { createNotification } from '@/lib/actions/notification.actions';

import { config } from '@/config';
const CAP = config.fyatu.mirror.cap;           // plafond miroir par carte (devise de la carte)
const RESERVE = config.fyatu.mirror.reserve;   // part du portefeuille jamais envoyée sur la carte
const MIN_STEP = config.fyatu.mirror.minStep;  // on ne bouge pas la carte pour moins que ça
const r2 = (n: number) => Math.round(n * 100) / 100;

let schemaReady: Promise<void> | null = null;

/** Crée (si absent) tables, colonnes et déclencheur. Additif et idempotent. */
export function ensureCardMirrorSchema(): Promise<void> {
    if (!schemaReady) {
        schemaReady = (async () => {
            try {
                await db.query(`ALTER TABLE cards ADD COLUMN IF NOT EXISTS mirror_balance NUMERIC(14,2) NOT NULL DEFAULT 0`);
                await db.query(`ALTER TABLE cards ADD COLUMN IF NOT EXISTS mirror_checked_at TIMESTAMPTZ`);
                await db.query(`ALTER TABLE cards ADD COLUMN IF NOT EXISTS mirror_recon_diff NUMERIC(14,2)`);
                await db.query(`ALTER TABLE cards ADD COLUMN IF NOT EXISTS mirror_recon_seen_at TIMESTAMPTZ`);
                await db.query(`ALTER TABLE cards ADD COLUMN IF NOT EXISTS mirror_prebooked NUMERIC(14,2) NOT NULL DEFAULT 0`);
                await db.query(`ALTER TABLE cards ADD COLUMN IF NOT EXISTS mirror_prebooked_at TIMESTAMPTZ`);
                await db.query(`ALTER TABLE cards ADD COLUMN IF NOT EXISTS mirror_limits_set BOOLEAN NOT NULL DEFAULT FALSE`);
                await db.query(`CREATE TABLE IF NOT EXISTS fyatu_cardholders (user_id INTEGER PRIMARY KEY, cardholder_id TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())`);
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
                await db.query(`CREATE TABLE IF NOT EXISTS card_mirror_purchases (
                    related_id TEXT PRIMARY KEY, card_id INTEGER NOT NULL, user_id INTEGER NOT NULL, currency TEXT NOT NULL,
                    held NUMERIC(14,2) NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'AUTHORIZED', merchant TEXT,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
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
                          PERFORM pg_notify('card_mirror', '1');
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

/**
 * Contrôle de cohérence avec FYATU (filet de sécurité si un webhook est perdu ou en retard).
 * Le solde réel de la carte chez FYATU fait foi :
 *  - s'il est PLUS BAS que prévu (dépense ou frais que le portefeuille n'a pas encore enregistrés), on débite le
 *    portefeuille du même montant, mais seulement si l'écart est confirmé deux fois à 80 s d'intervalle
 *    (le webhook normal a eu le temps d'arriver) ;
 *  - s'il est plus haut que prévu, on ne crédite rien automatiquement : écart noté pour contrôle humain.
 * Tout est fait sous verrou de la ligne carte : le webhook et ce contrôle ne peuvent pas s'exécuter en même temps.
 */
export async function reconcileCard(cardId: number, force = false): Promise<number | null> {
    const client = await db.getConnection();
    const notify: Array<() => Promise<void>> = [];
    try {
        await client.query('BEGIN');
        const { rows } = await client.query('SELECT * FROM cards WHERE id = $1 FOR UPDATE', [cardId]);
        const card = rows[0];
        if (!card || !card.card_provider_id) { await client.query('ROLLBACK'); return null; }
        const ledger = Number(card.mirror_balance);
        const last = card.mirror_checked_at ? new Date(card.mirror_checked_at).getTime() : 0;
        if (!force && Date.now() - last < 60_000) { await client.query('ROLLBACK'); return ledger; }

        await client.query(`UPDATE card_mirror_ops SET status='UNKNOWN', updated_at=NOW() WHERE card_id=$1 AND status='PENDING' AND created_at < NOW() - INTERVAL '10 minutes'`, [card.id]);
        const fresh = await client.query(`SELECT 1 FROM card_mirror_ops WHERE card_id=$1 AND status='PENDING' LIMIT 1`, [card.id]);
        if (fresh.rows.length) { await client.query('ROLLBACK'); return ledger; }

        let api: number | null = null;
        try { api = pickBalance(await getFYATUCard(card.card_provider_id)); } catch { api = null; }
        if (api === null) { await client.query('ROLLBACK'); return ledger; }
        api = r2(api);

        // Opérations dont la confirmation n'est jamais arrivée : on cherche quelles combinaisons expliquent l'écart observé.
        const { rows: unk } = await client.query(`SELECT id, kind, amount FROM card_mirror_ops WHERE card_id=$1 AND status='UNKNOWN' ORDER BY id LIMIT 8`, [card.id]);
        let diff = r2(api - ledger);
        if (unk.length) {
            const signed = unk.map((o: any) => (o.kind === 'fund' ? 1 : -1) * Number(o.amount));
            let found = -1;
            for (let mask = 0; mask < (1 << unk.length) && found < 0; mask++) {
                let sum = 0;
                for (let i = 0; i < unk.length; i++) if (mask & (1 << i)) sum += signed[i];
                if (Math.abs(sum - diff) < 0.01) found = mask;
            }
            if (found >= 0) {
                for (let i = 0; i < unk.length; i++) await client.query(`UPDATE card_mirror_ops SET status=$2, updated_at=NOW() WHERE id=$1`, [unk[i].id, (found & (1 << i)) ? 'DONE' : 'FAILED']);
                await client.query(`UPDATE cards SET mirror_balance=$2, mirror_checked_at=NOW(), mirror_recon_diff=NULL WHERE id=$1`, [card.id, api]);
                await client.query('COMMIT');
                return api;
            }
            await client.query(`UPDATE card_mirror_ops SET status='FAILED', error='non confirmée', updated_at=NOW() WHERE card_id=$1 AND status='UNKNOWN'`, [card.id]);
            await client.query(`INSERT INTO card_mirror_drift(user_id, card_id, kind, amount, note) VALUES ($1,$2,'unknown_ops_mismatch',$3,$4)`, [card.user_id, card.id, diff, `registre=${ledger} fyatu=${api}`]);
            await client.query(`UPDATE cards SET mirror_balance=$2, mirror_checked_at=NOW(), mirror_recon_diff=NULL WHERE id=$1`, [card.id, api]);
            await client.query('COMMIT');
            return api;
        }

        if (Math.abs(diff) < 0.01) {
            await client.query(`UPDATE cards SET mirror_checked_at=NOW(), mirror_recon_diff=NULL WHERE id=$1`, [card.id]);
            await client.query('COMMIT');
            return ledger;
        }

        if (diff > 0) {
            await client.query(`INSERT INTO card_mirror_drift(user_id, card_id, kind, amount, note) VALUES ($1,$2,'unexplained_credit',$3,$4)`, [card.user_id, card.id, diff, `registre=${ledger} fyatu=${api} : à vérifier (remboursement non reçu ?)`]);
            console.error('[card-mirror] ALERTE crédit inexpliqué', card.id, diff);
            await client.query(`UPDATE cards SET mirror_balance=$2, mirror_checked_at=NOW(), mirror_recon_diff=NULL WHERE id=$1`, [card.id, api]);
            await client.query('COMMIT');
            return api;
        }

        // diff < 0 : dépense non encore enregistrée sur le portefeuille
        const seen = card.mirror_recon_seen_at ? new Date(card.mirror_recon_seen_at).getTime() : 0;
        const same = card.mirror_recon_diff !== null && Math.abs(Number(card.mirror_recon_diff) - diff) < 0.01;
        if (!(same && Date.now() - seen >= 80_000)) {
            if (!same) await client.query(`UPDATE cards SET mirror_recon_diff=$2, mirror_recon_seen_at=NOW(), mirror_checked_at=NOW() WHERE id=$1`, [card.id, diff]);
            else await client.query(`UPDATE cards SET mirror_checked_at=NOW() WHERE id=$1`, [card.id]);
            await client.query('COMMIT');
            return ledger;
        }
        const owed = Math.abs(diff);
        const currency = String(card.currency || 'USD').toUpperCase();
        const w = await creditOrDebitWallet(client, Number(card.user_id), currency, owed, -1);
        if (w.shortfall > 0) await client.query(`INSERT INTO card_mirror_drift(user_id, card_id, kind, amount, note) VALUES ($1,$2,'wallet_shortfall',$3,$4)`, [card.user_id, card.id, w.shortfall, `rapprochement ${owed} ${currency}, portefeuille insuffisant`]);
        await recordCardTransaction(client, Number(card.user_id), 'CARD_PAY', owed, currency, 'Dépense ou frais carte (rapprochement)', { provider: 'FYATU', card_id: card.id, reconciled: true });
        await client.query(`UPDATE cards SET mirror_balance=$2, mirror_prebooked = CASE WHEN mirror_prebooked_at > NOW() - INTERVAL '30 minutes' THEN mirror_prebooked ELSE 0 END + $3, mirror_prebooked_at=NOW(), mirror_recon_diff=NULL, mirror_checked_at=NOW() WHERE id=$1`, [card.id, api, owed]);
        const uid = Number(card.user_id);
        notify.push(() => createNotification(uid, 'Paiement par carte', `Une dépense de ${owed.toFixed(2)} ${currency} faite avec votre carte a été enregistrée. Nouveau solde : ${w.newBalance.toFixed(2)} ${currency}.`));
        await client.query('COMMIT');
        for (const n of notify) await n().catch(() => {});
        await enqueueCardMirror(uid, currency, 1).catch(() => {});
        return api;
    } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('[card-mirror] reconcile', e);
        return null;
    } finally {
        client.release();
    }
}

/** Aligne la carte sur le portefeuille. Retourne un petit statut lisible dans les journaux. */
export async function syncUserCard(userId: number, currency: string): Promise<string> {
    await ensureCardMirrorSchema();
    const card = await mirrorCardFor(userId, currency);
    if (!card) return 'no-card';
    const { rows: pending } = await db.query(
        `SELECT 1 FROM card_mirror_ops WHERE card_id=$1 AND status='PENDING' AND created_at > NOW() - INTERVAL '10 minutes' LIMIT 1`, [card.id]);
    if (pending.length) return 'pending';

    const known = (await reconcileCard(Number(card.id))) ?? Number(card.mirror_balance);
    if (known < -0.009) return 'negative'; // la carte doit d'abord être régularisée (le webhook de solde négatif s'en charge)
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

/** Fixe les plafonds de dépense côté FYATU (jour et par transaction) : limite maximale de ce qu'une carte peut dépenser en cas de retard de synchro. */
async function ensureLimits(card: any) {
    try {
        await setFYATUCardLimits(card.card_provider_id, { daily: CAP, perTransaction: CAP });
        await db.query(`UPDATE cards SET mirror_limits_set = TRUE WHERE id = $1`, [card.id]);
    } catch (e: any) {
        const code = e instanceof FYATUError ? e.errorCode : '';
        // BIN sans limites : le solde de la carte est alors le plafond (déjà borné par le miroir).
        if (code === 'CARD_LIMITS_UNSUPPORTED' || code === 'CARD_TERMINATED' || code === 'CARD_EXPIRED') await db.query(`UPDATE cards SET mirror_limits_set = TRUE WHERE id = $1`, [card.id]).catch(() => {});
    }
}

/** Carte créée en différé (CREATING) : dès que le fournisseur la déclare ACTIVE, on l'active chez nous et on lance le miroir. */
export async function activateCardIfIssued(cardId: number): Promise<boolean> {
    const { rows } = await db.query('SELECT * FROM cards WHERE id = $1', [cardId]);
    const c = rows[0];
    if (!c?.card_provider_id || String(c.status).toLowerCase() === 'active') return false;
    if (c.last4) return false; // inactive = gelée, pas en création
    const p: any = await getFYATUCard(c.card_provider_id).catch(() => null);
    if (!p || String(p.status || '').toUpperCase() !== 'ACTIVE') return false;
    const [mm, yy] = String(p.expirationDate || '').split('/');
    await db.query(`UPDATE cards SET status='active', last4=COALESCE($2,last4), exp_month=COALESCE($3,exp_month), exp_year=COALESCE($4,exp_year) WHERE id=$1`,
        [c.id, p.last4 || null, Number(mm) || null, Number(yy) || null]);
    await enqueueCardMirror(Number(c.user_id), String(c.currency).toUpperCase()).catch(() => {});
    return true;
}

async function periodicChecks() {
    const { rows: waiting } = await db.query(
        `SELECT id FROM cards WHERE card_provider_id IS NOT NULL AND LOWER(COALESCE(status,'')) = 'inactive' AND last4 IS NULL AND created_at > NOW() - INTERVAL '3 hours' LIMIT 20`);
    for (const w of waiting) await activateCardIfIssued(Number(w.id)).catch(() => {});
    const { rows } = await db.query(
        `SELECT * FROM cards WHERE card_provider_id IS NOT NULL AND LOWER(COALESCE(status,'')) IN ('active','inactive')
         ORDER BY mirror_checked_at NULLS FIRST LIMIT 20`);
    for (const c of rows) {
        if (!c.mirror_limits_set && String(c.status).toLowerCase() === 'active') await ensureLimits(c);
        if (Number(c.mirror_balance) !== 0 || c.mirror_recon_diff !== null) await reconcileCard(Number(c.id), true);
        else await db.query(`UPDATE cards SET mirror_checked_at = NOW() WHERE id = $1`, [c.id]);
    }
}

let timer: NodeJS.Timeout | null = null;
let checkTimer: NodeJS.Timeout | null = null;
let listener: any = null;
let busy = false;
const kick = () => {
    if (busy) return;
    busy = true;
    processCardMirrorQueue().catch(e => console.error('[card-mirror] worker', e)).finally(() => { busy = false; });
};

async function startListener() {
    try {
        const { Client } = await import('pg');
        const c = new Client({
            host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
            port: process.env.DB_PORT ? parseInt(process.env.DB_PORT, 10) : 5432,
            ...(process.env.DB_SSL_CA ? { ssl: { ca: process.env.DB_SSL_CA, rejectUnauthorized: true } } : {}),
        });
        c.on('error', () => { listener = null; setTimeout(startListener, 10_000); });
        c.on('end', () => { listener = null; setTimeout(startListener, 10_000); });
        c.on('notification', () => kick());
        await c.connect();
        await c.query('LISTEN card_mirror');
        listener = c;
    } catch { setTimeout(startListener, 15_000); }
}

/** Démarre le travailleur une seule fois par processus : réaction immédiate (LISTEN) + balayage de sécurité toutes les 5 s + contrôles toutes les 2 min. */
export function startCardMirrorWorker() {
    if (timer) return;
    timer = setInterval(kick, 5000);
    checkTimer = setInterval(() => { periodicChecks().catch(e => console.error('[card-mirror] contrôle', e)); }, 120_000);
    (timer as any).unref?.(); (checkTimer as any).unref?.();
    startListener();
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

function classifyTransaction(event: string, data: any): 'auth' | 'clear' | 'reverse' | 'refund' | 'adjust' | null {
    if (event === 'transaction.authorized') return 'auth';
    if (event === 'transaction.cleared') return 'clear';
    if (event === 'transaction.reversed') return 'reverse';
    if (event === 'transaction.refunded') return 'refund';
    const type = String(data?.type || '').toUpperCase();
    const status = String(data?.status || '').toUpperCase();
    if (type === 'PURCHASE' && status === 'AUTHORIZED') return 'auth';
    if (type === 'PURCHASE' && status === 'CLEARED') return 'clear';
    if (type === 'REVERSAL' || status === 'REVERSED') return 'reverse';
    if (type === 'REFUND' || status === 'REFUNDED') return 'refund';
    if (type === 'ADJUSTMENT') return 'adjust';
    return null;
}

export async function handleFyatuEvent(body: any): Promise<{ ok: boolean; duplicate?: boolean; ignored?: boolean }> {
    await ensureCardMirrorSchema();
    const event = norm(body?.event || body?.type);
    const data = body?.data || {};
    const key = String(body?.eventId || `${event}:${data.reference || data.ledgerTransactionId || data.cardId}:${data.timestamp || ''}`);
    const client = await db.getConnection();
    const notify: Array<() => Promise<void>> = [];
    let enqueueFor: { userId: number; currency: string } | null = null;
    let freezeAfter: string | null = null;
    let settleFund: { cardId: string; amount: number; reference: string } | null = null;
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
            case 'card.issued': {
                // Émission asynchrone terminée : la carte devient utilisable (statut, 4 derniers chiffres, expiration).
                const exp = String(data.expirationDate || data.expiryDate || '');
                const [mm, yy] = exp.split('/');
                await client.query(
                    `UPDATE cards SET status = 'active', last4 = COALESCE($2, last4), exp_month = COALESCE($3, exp_month), exp_year = COALESCE($4, exp_year) WHERE id = $1`,
                    [card.id, data.last4 || null, Number(mm) || null, Number(yy) || null]);
                break; // enqueueFor reste actif : le miroir aligne la carte sur le portefeuille
            }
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
            case 'transaction.authorized':
            case 'transaction.cleared':
            case 'transaction.reversed':
            case 'transaction.refunded':
            case 'transaction.processed': {
                const kind = classifyTransaction(event, data);
                const relatedId = String(data.relatedTransactionId || data.chargeId || data.transactionId || '');
                const merchant = data.merchant?.name || 'un marchand';
                const apply = async (delta: number) => {
                    // delta < 0 : le portefeuille est débité ; delta > 0 : il est recrédité.
                    if (Math.abs(delta) < 0.005) return { newBalance: await walletBalance(userId, currency, client), shortfall: 0 };
                    const w = await creditOrDebitWallet(client, userId, currency, Math.abs(delta), delta < 0 ? -1 : +1);
                    await client.query(`UPDATE cards SET mirror_balance = mirror_balance + $2 WHERE id = $1`, [card.id, r2(delta)]);
                    if (w.shortfall > 0) await client.query(`INSERT INTO card_mirror_drift(user_id, card_id, kind, amount, note) VALUES ($1,$2,'wallet_shortfall',$3,$4)`, [userId, card.id, w.shortfall, `paiement ${Math.abs(delta)} ${currency}, portefeuille insuffisant`]);
                    return w;
                };
                // Dépense déjà enregistrée par le contrôle de cohérence (webhook arrivé en retard) : on ne débite pas deux fois.
                const consumePrebooked = async (amt: number) => {
                    const pre = Number(card.mirror_prebooked || 0);
                    const preAt = card.mirror_prebooked_at ? new Date(card.mirror_prebooked_at).getTime() : 0;
                    if (pre >= amt - 0.009 && Date.now() - preAt < 30 * 60_000) {
                        await client.query(`UPDATE cards SET mirror_prebooked = mirror_prebooked - $2 WHERE id = $1`, [card.id, amt]);
                        return true;
                    }
                    return false;
                };
                const { rows: pr } = relatedId ? await client.query(`SELECT * FROM card_mirror_purchases WHERE related_id = $1 FOR UPDATE`, [relatedId]) : { rows: [] as any[] };
                const known = pr[0];

                if (kind === 'auth' || kind === 'clear') {
                    // AUTHORIZED = montant réservé sur la carte ; CLEARED = montant final. Le portefeuille suit le montant retenu.
                    const wanted = amount;
                    const held = known ? Number(known.held) : 0;
                    if (!known && await consumePrebooked(wanted)) {
                        await client.query(`INSERT INTO card_mirror_purchases(related_id, card_id, user_id, currency, held, status, merchant) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`, [relatedId, card.id, userId, currency, wanted, kind === 'clear' ? 'CLEARED' : 'AUTHORIZED', merchant]);
                        break;
                    }
                    const delta = r2(wanted - held); // > 0 : débiter davantage
                    if (kind === 'auth' && known) break; // doublon d'autorisation
                    const w: any = await apply(-delta);
                    await client.query(`INSERT INTO card_mirror_purchases(related_id, card_id, user_id, currency, held, status, merchant) VALUES ($1,$2,$3,$4,$5,$6,$7)
                        ON CONFLICT (related_id) DO UPDATE SET held = EXCLUDED.held, status = EXCLUDED.status, updated_at = NOW()`,
                        [relatedId || `tx_${data.transactionId}`, card.id, userId, currency, wanted, kind === 'clear' ? 'CLEARED' : 'AUTHORIZED', merchant]);
                    if (!known || Math.abs(delta) >= 0.005) {
                        await recordCardTransaction(client, userId, delta >= 0 ? 'CARD_PAY' : 'CARD_REFUND', Math.abs(delta), currency, `${delta >= 0 ? 'Paiement carte' : 'Ajustement carte'} - ${merchant}`, { provider: 'FYATU', card_id: card.id, related: relatedId, stage: kind });
                        if (delta > 0) notify.push(() => createNotification(userId, 'Paiement par carte', `Paiement de ${delta.toFixed(2)} ${currency} chez ${merchant}. Nouveau solde : ${Number(w.newBalance).toFixed(2)} ${currency}.`));
                    }
                } else if (kind === 'reverse') {
                    if (known && Number(known.held) > 0) {
                        const back = Number(known.held);
                        const w: any = await apply(+back);
                        await client.query(`UPDATE card_mirror_purchases SET held = 0, status = 'REVERSED', updated_at = NOW() WHERE related_id = $1`, [relatedId]);
                        await recordCardTransaction(client, userId, 'CARD_REFUND', back, currency, `Annulation carte - ${known.merchant || merchant}`, { provider: 'FYATU', card_id: card.id, related: relatedId });
                        notify.push(() => createNotification(userId, 'Paiement annulé', `Un paiement de ${back.toFixed(2)} ${currency} a été annulé. Nouveau solde : ${Number(w.newBalance).toFixed(2)} ${currency}.`));
                    }
                } else if (kind === 'refund') {
                    const w: any = await apply(+amount);
                    await recordCardTransaction(client, userId, 'CARD_REFUND', amount, currency, `Remboursement carte - ${merchant}`, { provider: 'FYATU', card_id: card.id, related: relatedId });
                    notify.push(() => createNotification(userId, 'Remboursement carte', `Votre portefeuille a été recrédité de ${amount.toFixed(2)} ${currency}. Nouveau solde : ${Number(w.newBalance).toFixed(2)} ${currency}.`));
                } else if (kind === 'declined') {
                    notify.push(() => createNotification(userId, 'Paiement refusé', `Un paiement par carte de ${amount.toFixed(2)} ${currency} a été refusé.`));
                    enqueueFor = null;
                } else {
                    // adjustment / frais : le contrôle de cohérence (solde réel FYATU) les enregistre sur le portefeuille.
                    await client.query(`UPDATE cards SET mirror_checked_at = NULL WHERE id = $1`, [card.id]);
                }
                break;
            }
            case 'card.negative.balance': {
                // Le réseau a prélevé plus que le solde (frais, capture supérieure...). FYATU nous facture : on récupère sur le portefeuille.
                const owed = r2(Number(data.amount || 0));
                const w = await creditOrDebitWallet(client, userId, currency, owed, -1);
                if (w.shortfall > 0) {
                    await client.query(`INSERT INTO card_mirror_drift(user_id, card_id, kind, amount, note) VALUES ($1,$2,'negative_unrecovered',$3,$4)`, [userId, card.id, w.shortfall, 'solde négatif : portefeuille insuffisant, carte gelée']);
                    await client.query(`UPDATE cards SET status='inactive' WHERE id=$1`, [card.id]);
                    console.error('[card-mirror] ALERTE solde négatif non récupéré', card.id, w.shortfall);
                    freezeAfter = String(card.card_provider_id);
                }
                await client.query(`UPDATE cards SET mirror_balance = $2 WHERE id = $1`, [card.id, -owed]);
                if (w.applied > 0) {
                    const ref = `mir_${card.id}_neg_${Date.now().toString(36)}`;
                    await client.query(`INSERT INTO card_mirror_ops(card_id, provider_card_id, user_id, currency, kind, amount, reference) VALUES ($1,$2,$3,$4,'fund',$5,$6)`, [card.id, card.card_provider_id, userId, currency, Math.max(w.applied, 1), ref]);
                    settleFund = { cardId: String(card.card_provider_id), amount: Math.max(w.applied, 1), reference: ref };
                }
                await recordCardTransaction(client, userId, 'CARD_PAY', w.applied, currency, 'Régularisation carte (frais ou dépassement)', { provider: 'FYATU', card_id: card.id, negative_balance: true });
                notify.push(() => createNotification(userId, 'Régularisation carte', `Des frais de ${owed.toFixed(2)} ${currency} liés à votre carte ont été prélevés sur votre portefeuille.`));
                break;
            }
            case 'card.negative.balance.settled':
                await client.query(`UPDATE cards SET mirror_checked_at = NULL WHERE id = $1`, [card.id]);
                break;
            case 'transaction.declined':
                notify.push(() => createNotification(userId, 'Paiement refusé', `Un paiement par carte de ${amount.toFixed(2)} ${currency} a été refusé.`));
                enqueueFor = null;
                break;
            case 'transaction.fee':
                await client.query(`UPDATE cards SET mirror_checked_at = NULL WHERE id = $1`, [card.id]); // frais : enregistrés par le contrôle de cohérence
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
    if (settleFund) {
        try { await fundFYATUCard(settleFund.cardId, settleFund.amount, settleFund.reference); }
        catch (e: any) { await db.query(`UPDATE card_mirror_ops SET status='FAILED', error=$2 WHERE reference=$1`, [settleFund.reference, String(e?.message || '').slice(0, 300)]).catch(() => {}); }
    }
    if (freezeAfter) { try { await freezeFYATUCard(freezeAfter); } catch { /* gel déjà appliqué côté CashPay */ } }
    for (const n of notify) await n().catch(() => {});
    if (enqueueFor) await enqueueCardMirror(enqueueFor.userId, enqueueFor.currency, 1).catch(() => {});
    return { ok: true };
}
