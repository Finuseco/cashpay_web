import { db } from '@/lib/db';
import { countryToCode } from '@/lib/utils';
import { requireSuperAgent, countryIdentity } from '@/lib/super-agent-access';
import { ensureMonpaysGeo } from '@/lib/monpays-geo';
import { ensureMonpaysNetwork, savePoint } from '@/lib/monpays-network';
import { listHotspotsForReview, setHotspotStatus, ensureWifi } from '@/lib/wifi-hotspots';

/** Validation MonPays (entreprises, chauffeurs, points) par l'administration et les super agents de chaque pays. */
async function scope(country?: string) {
  const actor = await requireSuperAgent();
  const code = actor.role === 'Admin' ? (country ? countryToCode(country) || country.toUpperCase() : null) : countryToCode(actor.country);
  return { actor, code: code ? String(code).toUpperCase() : null };
}
const inScope = (code: string | null, other?: string | null) => !code || (countryToCode(other || '') || String(other || '')).toUpperCase() === code;

export async function reviewOverview(country?: string) {
  await ensureMonpaysGeo(); await ensureMonpaysNetwork();
  const { code } = await scope(country);
  const companies = (await db.query(`SELECT mc.id, mc.company_name, mc.category, mc.country, mc.address, mc.phone, mc.email, mc.status, mc.province, mc.commune, mc.latitude, mc.longitude, mc.review_note, mc.created_at, u.full_name AS owner_name
    FROM monpays_companies mc LEFT JOIN users u ON u.id = mc.owner_user_id ORDER BY (mc.status='pending') DESC, mc.created_at DESC LIMIT 400`)).rows.filter((r: any) => inScope(code, r.country));
  const drivers = (await db.query(`SELECT d.user_id, d.country_code, d.full_name, d.phone, d.vehicle_model, d.vehicle_color, d.plate, d.license_number, d.id_number, d.status, d.reject_reason, d.is_online, d.rides_count, d.created_at
    FROM taxi_drivers d ORDER BY (d.status='pending') DESC, d.created_at DESC LIMIT 400`)).rows.filter((r: any) => inScope(code, r.country_code));
  const points = (await db.query(`SELECT id, kind, name, country_code, province, commune, city, address, phone, opening_hours, latitude, longitude, status FROM cashpay_points ORDER BY created_at DESC LIMIT 400`)).rows.filter((r: any) => inScope(code, r.country_code));
  const hotspots = (await listHotspotsForReview()).filter((r: any) => inScope(code, r.country_code));
  return { companies, drivers, points, hotspots };
}

export async function reviewCompany(companyId: number, decision: 'approve' | 'reject' | 'suspend', note?: string) {
  await ensureMonpaysGeo();
  const { actor, code } = await scope();
  const c = (await db.query('SELECT id, country, company_name, owner_user_id FROM monpays_companies WHERE id=$1', [companyId])).rows[0];
  if (!c) return { success: false, error: 'Entreprise introuvable.' };
  if (actor.role !== 'Admin' && !inScope(code, c.country)) return { success: false, error: 'Entreprise hors de votre pays.' };
  const status = decision === 'approve' ? 'verified' : decision === 'reject' ? 'rejected' : 'suspended';
  const n = String(note || '').slice(0, 300) || null;
  try {
    await db.query('UPDATE monpays_companies SET status=$2, reviewed_by=$3, reviewed_at=NOW(), review_note=$4 WHERE id=$1', [companyId, status, actor.id, n]);
  } catch (e: any) {
    // Anciennes bases : la contrainte de statut n'accepte que certains états. On garde « pending » avec la raison.
    if (e?.code === '23514' && decision !== 'approve') await db.query(`UPDATE monpays_companies SET status='pending', reviewed_by=$2, reviewed_at=NOW(), review_note=$3 WHERE id=$1`, [companyId, actor.id, n || (decision === 'reject' ? 'Refusée' : 'Suspendue')]);
    else throw e;
  }
  return { success: true };
}

export async function reviewDriverStaff(userId: number, decision: 'approve' | 'reject' | 'suspend', reason?: string) {
  await ensureMonpaysNetwork();
  const { actor, code } = await scope();
  const d = (await db.query('SELECT user_id, country_code FROM taxi_drivers WHERE user_id=$1', [userId])).rows[0];
  if (!d) return { success: false, error: 'Chauffeur introuvable.' };
  if (actor.role !== 'Admin' && !inScope(code, d.country_code)) return { success: false, error: 'Chauffeur hors de votre pays.' };
  if (decision === 'approve') await db.query(`UPDATE taxi_drivers SET status='approved', approved_at=NOW(), reject_reason=NULL WHERE user_id=$1`, [userId]);
  else if (decision === 'reject') await db.query(`UPDATE taxi_drivers SET status='rejected', is_online=FALSE, reject_reason=$2 WHERE user_id=$1`, [userId, String(reason || '').slice(0, 300) || null]);
  else await db.query(`UPDATE taxi_drivers SET status='suspended', is_online=FALSE WHERE user_id=$1`, [userId]);
  return { success: true };
}

/** Ajout d'un chauffeur par l'équipe : le compte CashPay est retrouvé par son téléphone. */
export async function addDriverStaff(b: any) {
  await ensureMonpaysNetwork();
  const { actor, code } = await scope(b.country);
  const t = (v: any, n: number) => String(v || '').trim().slice(0, n);
  const digits = t(b.phone, 40).replace(/\D/g, '');
  if (digits.length < 7) return { success: false, error: 'Téléphone du chauffeur requis.' };
  if (!t(b.plate, 30) || !t(b.vehicleModel, 80) || !t(b.licenseNumber, 60)) return { success: false, error: 'Plaque, véhicule et permis sont requis.' };
  const u = (await db.query(`SELECT id, full_name, country FROM users WHERE regexp_replace(COALESCE(phone,''), '\\D', '', 'g') LIKE '%' || $1 ORDER BY id LIMIT 1`, [digits.slice(-9)])).rows[0];
  if (!u) return { success: false, error: "Aucun compte CashPay avec ce téléphone. Le chauffeur doit d'abord créer son compte." };
  const uc = (countryToCode(u.country || '') || '').toUpperCase();
  if (actor.role !== 'Admin' && !inScope(code, uc)) return { success: false, error: 'Ce compte est hors de votre pays.' };
  const cc = uc || code;
  if (!cc) return { success: false, error: 'Pays introuvable.' };
  await db.query(`INSERT INTO taxi_drivers(user_id,country_code,full_name,phone,vehicle_model,vehicle_color,plate,license_number,id_number,status,approved_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,CASE WHEN $10='approved' THEN NOW() END)
    ON CONFLICT (user_id) DO UPDATE SET full_name=$3,phone=$4,vehicle_model=$5,vehicle_color=$6,plate=$7,license_number=$8,id_number=$9,status=$10,reject_reason=NULL,approved_at=CASE WHEN $10='approved' THEN NOW() ELSE taxi_drivers.approved_at END`,
    [u.id, cc, t(b.fullName, 160) || u.full_name, t(b.phone, 40), t(b.vehicleModel, 80), t(b.vehicleColor, 40), t(b.plate, 30).toUpperCase(), t(b.licenseNumber, 60), t(b.idNumber, 60), b.approve === false ? 'pending' : 'approved']);
  return { success: true, name: u.full_name };
}

export async function savePointStaff(b: any) {
  const { actor, code } = await scope(b.country);
  const countryCode = actor.role === 'Admin' ? (countryToCode(String(b.country || '')) || String(b.countryCode || '')) : code;
  if (!countryCode) return { success: false, error: 'Pays requis.' };
  return savePoint(actor.id, { ...b, country: countryCode, countryCode });
}
export { countryIdentity };

export async function reviewHotspot(id: number, decision: 'approve' | 'reject' | 'suspend') {
  await ensureWifi();
  const { actor, code } = await scope();
  const h = (await db.query('SELECT country_code FROM wifi_hotspots WHERE id=$1', [id])).rows[0];
  if (!h) return { success: false, error: 'Réseau introuvable.' };
  if (actor.role !== 'Admin' && !inScope(code, h.country_code)) return { success: false, error: 'Réseau hors de votre pays.' };
  return setHotspotStatus(id, decision === 'approve' ? 'active' : decision === 'reject' ? 'rejected' : 'suspended');
}
