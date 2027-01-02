import crypto from 'crypto';
import { db } from '@/lib/db';
import { countryToCode } from '@/lib/utils';
import { distanceKm } from '@/lib/monpays-geo';
import { createTransaction } from '@/lib/actions/transaction.actions';

/**
 * Wi-Fi CashPay : un propriétaire de connexion (Starlink ou autre) partage son réseau derrière un routeur MikroTik (Hotspot).
 * Le routeur appelle CashPay toutes les minutes (connexion sortante, compatible CGNAT) et applique les codes à créer ou à retirer.
 */
let ready: Promise<void> | null = null;
export function ensureWifi(): Promise<void> {
  if (!ready) ready = (async () => {
    await db.query(`CREATE TABLE IF NOT EXISTS wifi_hotspots(
      id SERIAL PRIMARY KEY, owner_user_id INTEGER NOT NULL, country_code VARCHAR(8) NOT NULL, name VARCHAR(160) NOT NULL, ssid VARCHAR(64),
      province VARCHAR(120), commune VARCHAR(120), address VARCHAR(300), latitude DOUBLE PRECISION, longitude DOUBLE PRECISION,
      token_hash VARCHAR(64), status VARCHAR(20) NOT NULL DEFAULT 'pending', router_last_seen TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await db.query(`CREATE TABLE IF NOT EXISTS wifi_plans(
      id SERIAL PRIMARY KEY, hotspot_id INTEGER NOT NULL, name VARCHAR(80) NOT NULL, duration_minutes INTEGER NOT NULL, price NUMERIC(18,4) NOT NULL,
      currency VARCHAR(8) NOT NULL, rate_limit VARCHAR(30), is_active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await db.query(`CREATE TABLE IF NOT EXISTS wifi_subscriptions(
      id SERIAL PRIMARY KEY, hotspot_id INTEGER NOT NULL, plan_id INTEGER NOT NULL, user_id INTEGER, code VARCHAR(16) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'active', starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), ends_at TIMESTAMPTZ NOT NULL,
      price NUMERIC(18,4) NOT NULL DEFAULT 0, currency VARCHAR(8), auto_renew BOOLEAN NOT NULL DEFAULT FALSE, source VARCHAR(12) NOT NULL DEFAULT 'app',
      removed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS wifi_sub_code_idx ON wifi_subscriptions(hotspot_id, code)`);
    await db.query(`CREATE INDEX IF NOT EXISTS wifi_sub_user_idx ON wifi_subscriptions(user_id, status)`);
  })().catch(e => { ready = null; throw e; });
  return ready;
}

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const newCode = () => crypto.randomInt(0, 100000000).toString().padStart(8, '0');
const num = (v: any) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const t = (v: any, n: number) => String(v || '').trim().slice(0, n);
const BASE = 'https://app.cashpay-all.com';

const planOut = (p: any) => ({ id: p.id, name: p.name, durationMinutes: p.duration_minutes, price: Number(p.price), currency: p.currency, rateLimit: p.rate_limit, active: p.is_active });
const hotspotOut = (h: any, plans: any[] = [], extra: any = {}) => ({
  id: h.id, name: h.name, ssid: h.ssid, province: h.province, commune: h.commune, address: h.address, latitude: h.latitude, longitude: h.longitude, status: h.status,
  online: !!h.router_last_seen && Date.now() - new Date(h.router_last_seen).getTime() < 3 * 60 * 1000, plans: plans.map(planOut), ...extra,
});

/** Un propriétaire enregistre son réseau ; il n'est visible du public qu'après validation de l'équipe. */
export async function createHotspot(user: any, b: any) {
  await ensureWifi();
  const code = (countryToCode(user.country || '') || '').toUpperCase();
  if (!code) return { success: false, error: "Votre pays n'est pas configuré." };
  const lat = num(b.latitude), lng = num(b.longitude);
  if (!t(b.name, 160) || lat == null || lng == null) return { success: false, error: 'Nom et position sur la carte requis.' };
  const token = crypto.randomBytes(24).toString('hex');
  const r = await db.query(`INSERT INTO wifi_hotspots(owner_user_id,country_code,name,ssid,province,commune,address,latitude,longitude,token_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [user.id, code, t(b.name, 160), t(b.ssid, 64) || null, t(b.province, 120) || null, t(b.commune, 120) || null, t(b.address, 300) || null, lat, lng, sha(token)]);
  return { success: true, id: r.rows[0].id, setup: setupScript(token) };
}

/** Nouveau jeton (l'ancien cesse de fonctionner) + script à coller dans le terminal du routeur. */
export async function regenerateSetup(userId: number, hotspotId: number) {
  await ensureWifi();
  const token = crypto.randomBytes(24).toString('hex');
  const r = await db.query('UPDATE wifi_hotspots SET token_hash=$3 WHERE id=$1 AND owner_user_id=$2', [hotspotId, userId, sha(token)]);
  if (!r.rowCount) return { success: false, error: 'Réseau introuvable.' };
  return { success: true, setup: setupScript(token) };
}

function setupScript(token: string) {
  const url = `${BASE}/api/v1/wifi/router/sync/${token}`;
  return [
    '# 1) Configurez d’abord le Hotspot MikroTik une seule fois : /ip hotspot setup (connexion par nom d’utilisateur et mot de passe).',
    '# 2) Collez ensuite ces lignes dans Terminal (Winbox ou SSH) :',
    '/system script add name=cashpay-sync policy=read,write,test,policy,ftp source=":do { /tool fetch url=\\"' + url + '\\" mode=https dst-path=cashpay-sync.rsc; :delay 2s; /import file-name=cashpay-sync.rsc } on-error={}"',
    '/system scheduler add name=cashpay-sync interval=1m on-event="/system script run cashpay-sync" policy=read,write,test,policy,ftp',
  ].join('\n');
}

export async function myHotspots(userId: number) {
  await ensureWifi();
  const hs = (await db.query('SELECT * FROM wifi_hotspots WHERE owner_user_id=$1 ORDER BY id DESC', [userId])).rows;
  const out = [];
  for (const h of hs) {
    const plans = (await db.query('SELECT * FROM wifi_plans WHERE hotspot_id=$1 ORDER BY duration_minutes', [h.id])).rows;
    const st = (await db.query(`SELECT COUNT(*) FILTER (WHERE status='active' AND ends_at>NOW())::int active, COALESCE(SUM(price) FILTER (WHERE source='app'),0)::float revenue FROM wifi_subscriptions WHERE hotspot_id=$1`, [h.id])).rows[0];
    out.push(hotspotOut(h, plans, { activeUsers: st.active, revenue: st.revenue }));
  }
  return out;
}

export async function savePlan(userId: number, hotspotId: number, b: any) {
  await ensureWifi();
  const h = (await db.query('SELECT id FROM wifi_hotspots WHERE id=$1 AND owner_user_id=$2', [hotspotId, userId])).rows[0];
  if (!h) return { success: false, error: 'Réseau introuvable.' };
  const dur = Math.round(Number(b.durationMinutes)), price = Number(b.price), cur = t(b.currency, 8).toUpperCase();
  if (!t(b.name, 80) || !(dur >= 10 && dur <= 60 * 24 * 366) || !(price >= 0) || !cur) return { success: false, error: 'Nom, durée, prix et devise requis.' };
  const rate = /^\d+[kKmM]?\/\d+[kKmM]?$/.test(t(b.rateLimit, 30)) ? t(b.rateLimit, 30) : null;
  if (b.id) await db.query('UPDATE wifi_plans SET name=$3,duration_minutes=$4,price=$5,currency=$6,rate_limit=$7,is_active=COALESCE($8,is_active) WHERE id=$1 AND hotspot_id=$2', [b.id, hotspotId, t(b.name, 80), dur, price, cur, rate, typeof b.active === 'boolean' ? b.active : null]);
  else await db.query('INSERT INTO wifi_plans(hotspot_id,name,duration_minutes,price,currency,rate_limit) VALUES ($1,$2,$3,$4,$5,$6)', [hotspotId, t(b.name, 80), dur, price, cur, rate]);
  return { success: true };
}

/** Réseaux validés du pays, du plus proche au plus éloigné, avec leurs forfaits actifs. */
export async function nearbyHotspots(country: string | null, lat: number | null, lng: number | null) {
  await ensureWifi();
  const code = (countryToCode(country || '') || '').toUpperCase();
  const hs = (await db.query(`SELECT * FROM wifi_hotspots WHERE status='active' AND ($1::text = '' OR country_code=$1)`, [code])).rows;
  const out = [];
  for (const h of hs) {
    const plans = (await db.query('SELECT * FROM wifi_plans WHERE hotspot_id=$1 AND is_active ORDER BY duration_minutes', [h.id])).rows;
    if (!plans.length) continue;
    const km = lat != null && lng != null && h.latitude != null ? Math.round(distanceKm(lat, lng, h.latitude, h.longitude) * 10) / 10 : null;
    out.push(hotspotOut(h, plans, { distanceKm: km }));
  }
  out.sort((a: any, b: any) => (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9));
  return out.slice(0, 40);
}

async function uniqueCode(hotspotId: number) {
  for (let i = 0; i < 10; i++) {
    const c = newCode();
    if (!(await db.query('SELECT 1 FROM wifi_subscriptions WHERE hotspot_id=$1 AND code=$2', [hotspotId, c])).rows.length) return c;
  }
  throw new Error('Code indisponible.');
}

/** Abonnement : le client est débité, le propriétaire crédité, un code est généré et envoyé au routeur à sa prochaine synchronisation. */
export async function subscribe(user: any, b: any) {
  await ensureWifi();
  const conn = await db.getConnection();
  try {
    await conn.query('BEGIN');
    const p = (await conn.query(`SELECT p.*, h.owner_user_id, h.name AS hname, h.status AS hstatus FROM wifi_plans p JOIN wifi_hotspots h ON h.id=p.hotspot_id WHERE p.id=$1 AND p.is_active`, [Number(b.planId)])).rows[0];
    if (!p || p.hstatus !== 'active') throw new Error("Ce forfait n'est plus disponible.");
    if (p.owner_user_id === user.id) throw new Error('Utilisez « Générer des codes » pour vos propres ventes.');
    const price = Number(p.price);
    let reference: string | undefined;
    if (price > 0) {
      const tx = await createTransaction({
        user, typeCode: 'PAYMENT', amount: price, currency: p.currency, sourceCurrency: b.sourceCurrency || undefined, receiver_id: p.owner_user_id,
        description: `Wi-Fi ${p.hname} : ${p.name}`, metadata: { source: 'wifi', hotspot_id: p.hotspot_id, plan_id: p.id }, connection: conn,
      });
      if (!tx.success) throw new Error(tx.error || 'Paiement refusé.');
      reference = tx.reference;
    }
    const code = await uniqueCode(p.hotspot_id);
    const sub = (await conn.query(`INSERT INTO wifi_subscriptions(hotspot_id,plan_id,user_id,code,ends_at,price,currency,auto_renew) VALUES ($1,$2,$3,$4,NOW() + ($5 || ' minutes')::interval,$6,$7,$8) RETURNING id, ends_at`,
      [p.hotspot_id, p.id, user.id, code, String(p.duration_minutes), price, p.currency, !!b.autoRenew])).rows[0];
    await conn.query('COMMIT');
    return { success: true, code, endsAt: sub.ends_at, reference };
  } catch (e: any) {
    await conn.query('ROLLBACK').catch(() => {});
    return { success: false, error: e?.message || 'Abonnement impossible.' };
  } finally { conn.release(); }
}

/** Codes vendus directement par le propriétaire (clients sans application). */
export async function createVouchers(userId: number, hotspotId: number, planId: number, count: number) {
  await ensureWifi();
  const p = (await db.query(`SELECT p.* FROM wifi_plans p JOIN wifi_hotspots h ON h.id=p.hotspot_id WHERE p.id=$1 AND h.id=$2 AND h.owner_user_id=$3`, [planId, hotspotId, userId])).rows[0];
  if (!p) return { success: false, error: 'Forfait introuvable.' };
  const n = Math.max(1, Math.min(50, Math.round(count || 1)));
  const codes: string[] = [];
  for (let i = 0; i < n; i++) {
    const c = await uniqueCode(hotspotId);
    // Le compteur du forfait démarre à la génération du code.
    await db.query(`INSERT INTO wifi_subscriptions(hotspot_id,plan_id,user_id,code,ends_at,price,currency,source) VALUES ($1,$2,NULL,$3,NOW() + ($4 || ' minutes')::interval,0,$5,'voucher')`, [hotspotId, planId, c, String(p.duration_minutes), p.currency]);
    codes.push(c);
  }
  return { success: true, codes };
}

export async function mySubscriptions(userId: number) {
  await ensureWifi();
  await processRenewals(userId);
  const { rows } = await db.query(`SELECT s.id, s.code, s.status, s.ends_at, s.auto_renew, s.price, s.currency, h.name AS hotspot, h.ssid, p.name AS plan
    FROM wifi_subscriptions s JOIN wifi_hotspots h ON h.id=s.hotspot_id JOIN wifi_plans p ON p.id=s.plan_id WHERE s.user_id=$1 ORDER BY s.id DESC LIMIT 50`, [userId]);
  return rows.map((r: any) => ({ id: r.id, code: r.code, hotspot: r.hotspot, ssid: r.ssid, plan: r.plan, endsAt: r.ends_at, autoRenew: r.auto_renew, price: Number(r.price), currency: r.currency, active: r.status === 'active' && new Date(r.ends_at) > new Date() }));
}

export async function setAutoRenew(userId: number, subId: number, on: boolean) {
  await ensureWifi();
  const r = await db.query('UPDATE wifi_subscriptions SET auto_renew=$3 WHERE id=$1 AND user_id=$2', [subId, userId, on]);
  return r.rowCount ? { success: true } : { success: false, error: 'Abonnement introuvable.' };
}

/**
 * Renouvellements : un abonnement échu avec renouvellement automatique est reconduit si le solde le permet ;
 * sinon il est arrêté et le routeur coupe l'accès. Appelé à chaque synchronisation du routeur.
 */
export async function processRenewals(onlyUser?: number) {
  await ensureWifi();
  const due = (await db.query(`SELECT s.id, s.user_id, s.hotspot_id, s.plan_id, s.code FROM wifi_subscriptions s WHERE s.status='active' AND s.ends_at <= NOW() AND ($1::int IS NULL OR s.user_id=$1) ORDER BY s.ends_at LIMIT 30`, [onlyUser ?? null])).rows;
  for (const s of due) {
    let renewed = false;
    const sub = (await db.query('SELECT auto_renew FROM wifi_subscriptions WHERE id=$1', [s.id])).rows[0];
    if (sub?.auto_renew && s.user_id) {
      const u = (await db.query('SELECT * FROM users WHERE id=$1', [s.user_id])).rows[0];
      const p = (await db.query(`SELECT p.*, h.owner_user_id, h.name AS hname FROM wifi_plans p JOIN wifi_hotspots h ON h.id=p.hotspot_id WHERE p.id=$1 AND p.is_active`, [s.plan_id])).rows[0];
      if (u && p) {
        const conn = await db.getConnection();
        try {
          await conn.query('BEGIN');
          if (Number(p.price) > 0) {
            const tx = await createTransaction({ user: { ...u, id: u.id } as any, typeCode: 'PAYMENT', amount: Number(p.price), currency: p.currency, receiver_id: p.owner_user_id,
              description: `Wi-Fi ${p.hname} : renouvellement ${p.name}`, metadata: { source: 'wifi', hotspot_id: p.hotspot_id, plan_id: p.id, renewal: true }, connection: conn });
            if (!tx.success) throw new Error(tx.error || 'Solde insuffisant.');
          }
          await conn.query(`UPDATE wifi_subscriptions SET ends_at = ends_at + ($2 || ' minutes')::interval, price=$3 WHERE id=$1`, [s.id, String(p.duration_minutes), Number(p.price)]);
          await conn.query('COMMIT'); renewed = true;
        } catch { await conn.query('ROLLBACK').catch(() => {}); } finally { conn.release(); }
      }
    }
    if (!renewed) await db.query(`UPDATE wifi_subscriptions SET status='expired' WHERE id=$1`, [s.id]);
  }
}

/** Script RouterOS renvoyé au routeur : profils des forfaits, codes à créer, codes échus à retirer. */
export async function routerScript(token: string): Promise<string | null> {
  await ensureWifi();
  const h = (await db.query('SELECT * FROM wifi_hotspots WHERE token_hash=$1', [sha(token)])).rows[0];
  if (!h) return null;
  await db.query('UPDATE wifi_hotspots SET router_last_seen=NOW() WHERE id=$1', [h.id]);
  await processRenewals();
  const plans = (await db.query('SELECT * FROM wifi_plans WHERE hotspot_id=$1', [h.id])).rows;
  const lines = ['# CashPay : synchronisation automatique. Ne modifiez pas ce fichier.'];
  for (const p of plans) {
    const name = `cp-${p.id}`;
    const rate = p.rate_limit ? ` rate-limit=${p.rate_limit}` : '';
    lines.push(`:do { /ip hotspot user profile add name=${name}${rate} } on-error={ :do { /ip hotspot user profile set [find name=${name}]${rate} } on-error={} }`);
  }
  if (h.status === 'active') {
    const act = (await db.query(`SELECT code, plan_id FROM wifi_subscriptions WHERE hotspot_id=$1 AND status='active' AND ends_at > NOW()`, [h.id])).rows;
    for (const s of act) lines.push(`:do { /ip hotspot user add name="${s.code}" password="${s.code}" profile=cp-${s.plan_id} comment="cashpay" } on-error={}`);
  }
  const gone = (await db.query(`SELECT id, code FROM wifi_subscriptions WHERE hotspot_id=$1 AND removed_at IS NULL AND (status<>'active' OR ends_at <= NOW()) LIMIT 200`, [h.id])).rows;
  for (const s of gone) lines.push(`:do { /ip hotspot active remove [find user="${s.code}"]; /ip hotspot user remove [find name="${s.code}"] } on-error={}`);
  if (gone.length) await db.query(`UPDATE wifi_subscriptions SET removed_at=NOW(), status=CASE WHEN status='active' THEN 'expired' ELSE status END WHERE id = ANY($1::int[])`, [gone.map((g: any) => g.id)]);
  return lines.join('\n') + '\n';
}

/** Validation par l'administration et les super agents (même principe que les entreprises). */
export async function listHotspotsForReview() {
  await ensureWifi();
  return (await db.query(`SELECT h.id, h.name, h.ssid, h.country_code, h.province, h.commune, h.address, h.latitude, h.longitude, h.status, h.router_last_seen, u.full_name AS owner_name, u.phone AS owner_phone
    FROM wifi_hotspots h LEFT JOIN users u ON u.id=h.owner_user_id ORDER BY (h.status='pending') DESC, h.id DESC LIMIT 300`)).rows;
}
export async function setHotspotStatus(id: number, status: 'active' | 'rejected' | 'suspended') {
  await ensureWifi();
  await db.query('UPDATE wifi_hotspots SET status=$2 WHERE id=$1', [id, status]);
  return { success: true };
}
