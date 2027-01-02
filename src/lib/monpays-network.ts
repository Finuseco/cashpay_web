import { db } from '@/lib/db';
import { countryToCode } from '@/lib/utils';
import { distanceKm } from '@/lib/monpays-geo';

const BASE = 'https://app.cashpay-all.com';
const abs = (v?: string | null) => (!v ? null : /^(https?:|data:)/i.test(v) ? v : BASE + (v.startsWith('/') ? v : '/' + v));

let ready: Promise<void> | null = null;
/** Tables du réseau MonPays : points CashPay (agences, shops, agents de retrait) et taxis enregistrés. */
export function ensureMonpaysNetwork(): Promise<void> {
  if (!ready) ready = (async () => {
    await db.query(`CREATE TABLE IF NOT EXISTS cashpay_points(
      id SERIAL PRIMARY KEY, kind VARCHAR(20) NOT NULL, name VARCHAR(160) NOT NULL, user_id INTEGER, country_code VARCHAR(8) NOT NULL,
      province VARCHAR(120), commune VARCHAR(120), city VARCHAR(120), address VARCHAR(300), phone VARCHAR(40), opening_hours VARCHAR(200),
      latitude DOUBLE PRECISION NOT NULL, longitude DOUBLE PRECISION NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'active',
      created_by INTEGER, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await db.query(`CREATE TABLE IF NOT EXISTS taxi_drivers(
      user_id INTEGER PRIMARY KEY, country_code VARCHAR(8) NOT NULL, full_name VARCHAR(160), phone VARCHAR(40),
      vehicle_model VARCHAR(80), vehicle_color VARCHAR(40), plate VARCHAR(30), license_number VARCHAR(60), id_number VARCHAR(60),
      photo_url TEXT, vehicle_photo_url TEXT, status VARCHAR(20) NOT NULL DEFAULT 'pending', reject_reason VARCHAR(300),
      is_online BOOLEAN NOT NULL DEFAULT FALSE, last_lat DOUBLE PRECISION, last_lng DOUBLE PRECISION, last_heading REAL, last_seen TIMESTAMPTZ,
      rating REAL NOT NULL DEFAULT 5, rides_count INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), approved_at TIMESTAMPTZ)`);
    await db.query(`CREATE TABLE IF NOT EXISTS taxi_rides(
      id SERIAL PRIMARY KEY, client_id INTEGER NOT NULL, driver_id INTEGER NOT NULL, pickup_lat DOUBLE PRECISION NOT NULL, pickup_lng DOUBLE PRECISION NOT NULL,
      pickup_label VARCHAR(300), dest_label VARCHAR(300), status VARCHAR(20) NOT NULL DEFAULT 'requested',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await db.query(`CREATE INDEX IF NOT EXISTS taxi_rides_driver_idx ON taxi_rides(driver_id, status)`);
    await db.query(`CREATE INDEX IF NOT EXISTS cashpay_points_country_idx ON cashpay_points(country_code, kind)`);
  })().catch(e => { ready = null; throw e; });
  return ready;
}

const num = (v: any) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

/** Points CashPay actifs du pays de l'utilisateur, triés par distance. */
export async function nearbyPoints(country: string | null, lat: number | null, lng: number | null, kind?: string, limit = 40) {
  await ensureMonpaysNetwork();
  const code = countryToCode(country || '');
  const { rows } = await db.query(`SELECT * FROM cashpay_points WHERE status='active' AND ($1::text IS NULL OR country_code=$1) AND ($2::text IS NULL OR $2='all' OR kind=$2)`, [code || null, kind || null]);
  const list = rows.map((r: any) => ({
    id: String(r.id), kind: r.kind, name: r.name, province: r.province, commune: r.commune, city: r.city, address: r.address, phone: r.phone, openingHours: r.opening_hours,
    latitude: Number(r.latitude), longitude: Number(r.longitude),
    distanceKm: lat != null && lng != null ? Math.round(distanceKm(lat, lng, Number(r.latitude), Number(r.longitude)) * 10) / 10 : null,
  }));
  list.sort((a: any, b: any) => (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9));
  return list.slice(0, limit);
}

export async function savePoint(adminId: number, b: any) {
  await ensureMonpaysNetwork();
  const kind = ['agency', 'shop', 'agent'].includes(b.kind) ? b.kind : null;
  const lat = num(b.latitude), lng = num(b.longitude);
  const code = countryToCode(String(b.country || '')) || String(b.countryCode || '').toUpperCase();
  if (!kind || !String(b.name || '').trim() || lat == null || lng == null || !code) return { success: false, error: 'Type, nom, pays et position sont requis.' };
  const t = (v: any, n: number) => String(v || '').slice(0, n) || null;
  if (b.id) {
    await db.query(`UPDATE cashpay_points SET kind=$1,name=$2,country_code=$3,province=$4,commune=$5,city=$6,address=$7,phone=$8,opening_hours=$9,latitude=$10,longitude=$11,status=COALESCE($12,status) WHERE id=$13`,
      [kind, t(b.name, 160), code, t(b.province, 120), t(b.commune, 120), t(b.city, 120), t(b.address, 300), t(b.phone, 40), t(b.openingHours, 200), lat, lng, b.status === 'inactive' || b.status === 'active' ? b.status : null, b.id]);
  } else {
    await db.query(`INSERT INTO cashpay_points(kind,name,user_id,country_code,province,commune,city,address,phone,opening_hours,latitude,longitude,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [kind, t(b.name, 160), num(b.userId), code, t(b.province, 120), t(b.commune, 120), t(b.city, 120), t(b.address, 300), t(b.phone, 40), t(b.openingHours, 200), lat, lng, adminId]);
  }
  return { success: true };
}

export async function listAllPoints() {
  await ensureMonpaysNetwork();
  return (await db.query(`SELECT * FROM cashpay_points ORDER BY created_at DESC LIMIT 500`)).rows;
}

// ---------- Taxis ----------
const driverOut = (r: any) => r && ({
  status: r.status, rejectReason: r.reject_reason, isOnline: r.is_online, fullName: r.full_name, phone: r.phone, vehicleModel: r.vehicle_model,
  vehicleColor: r.vehicle_color, plate: r.plate, rating: Number(r.rating), ridesCount: r.rides_count, photoUrl: abs(r.photo_url),
});

export async function myDriver(userId: number) {
  await ensureMonpaysNetwork();
  const r = (await db.query('SELECT * FROM taxi_drivers WHERE user_id=$1', [userId])).rows[0];
  return driverOut(r) || null;
}

export async function registerDriver(user: any, b: any) {
  await ensureMonpaysNetwork();
  const code = countryToCode(user.country || '');
  const t = (v: any, n: number) => String(v || '').trim().slice(0, n);
  if (!code) return { success: false, error: "Votre pays n'est pas configuré." };
  if (!t(b.fullName, 160) || !t(b.plate, 30) || !t(b.vehicleModel, 80) || !t(b.licenseNumber, 60) || !t(b.phone, 40)) return { success: false, error: 'Nom, téléphone, véhicule, plaque et permis sont requis.' };
  const ex = (await db.query('SELECT status FROM taxi_drivers WHERE user_id=$1', [user.id])).rows[0];
  if (ex && ex.status === 'approved') return { success: false, error: 'Vous êtes déjà chauffeur enregistré.' };
  await db.query(`INSERT INTO taxi_drivers(user_id,country_code,full_name,phone,vehicle_model,vehicle_color,plate,license_number,id_number,photo_url,vehicle_photo_url,status)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pending')
    ON CONFLICT (user_id) DO UPDATE SET full_name=$3,phone=$4,vehicle_model=$5,vehicle_color=$6,plate=$7,license_number=$8,id_number=$9,
      photo_url=COALESCE($10,taxi_drivers.photo_url),vehicle_photo_url=COALESCE($11,taxi_drivers.vehicle_photo_url),status='pending',reject_reason=NULL`,
    [user.id, code, t(b.fullName, 160), t(b.phone, 40), t(b.vehicleModel, 80), t(b.vehicleColor, 40), t(b.plate, 30).toUpperCase(), t(b.licenseNumber, 60), t(b.idNumber, 60), null, null]);
  return { success: true };
}

/** Position du chauffeur (appelée toutes les quelques secondes par son téléphone) et état en ligne. */
export async function driverPing(userId: number, b: any) {
  await ensureMonpaysNetwork();
  const d = (await db.query('SELECT status FROM taxi_drivers WHERE user_id=$1', [userId])).rows[0];
  if (!d || d.status !== 'approved') return { success: false, error: "Vous n'êtes pas encore chauffeur validé." };
  const lat = num(b.latitude), lng = num(b.longitude);
  const online = typeof b.online === 'boolean' ? b.online : null;
  await db.query(`UPDATE taxi_drivers SET is_online=COALESCE($2,is_online),
      last_lat=COALESCE($3,last_lat), last_lng=COALESCE($4,last_lng), last_heading=COALESCE($5,last_heading),
      last_seen=CASE WHEN $3::double precision IS NOT NULL THEN NOW() ELSE last_seen END WHERE user_id=$1`, [userId, online, lat, lng, num(b.heading)]);
  const pending = (await db.query(`SELECT id, pickup_lat, pickup_lng, pickup_label, dest_label, created_at FROM taxi_rides WHERE driver_id=$1 AND status IN ('requested','accepted') ORDER BY id DESC LIMIT 1`, [userId])).rows[0];
  return { success: true, ride: pending ? { id: pending.id, pickupLat: pending.pickup_lat, pickupLng: pending.pickup_lng, pickupLabel: pending.pickup_label, destLabel: pending.dest_label } : null };
}

/** Taxis validés, en ligne, vus il y a moins de 90 s, dans le pays du client. */
export async function nearbyTaxis(country: string | null, lat: number, lng: number, radiusKm = 10) {
  await ensureMonpaysNetwork();
  const code = countryToCode(country || '');
  const { rows } = await db.query(`SELECT user_id, full_name, vehicle_model, vehicle_color, plate, rating, rides_count, photo_url, last_lat, last_lng, last_heading
    FROM taxi_drivers WHERE status='approved' AND is_online AND last_seen > NOW() - INTERVAL '90 seconds' AND last_lat IS NOT NULL AND ($1::text IS NULL OR country_code=$1)`, [code || null]);
  return rows.map((r: any) => ({
    driverId: r.user_id, name: r.full_name, vehicle: [r.vehicle_model, r.vehicle_color].filter(Boolean).join(' · '), plate: r.plate, rating: Number(r.rating), rides: r.rides_count,
    photoUrl: abs(r.photo_url), latitude: r.last_lat, longitude: r.last_lng, heading: r.last_heading,
    distanceKm: Math.round(distanceKm(lat, lng, r.last_lat, r.last_lng) * 10) / 10,
  })).filter((r: any) => r.distanceKm <= radiusKm).sort((a: any, b: any) => a.distanceKm - b.distanceKm).slice(0, 30);
}

export async function requestRide(userId: number, b: any) {
  await ensureMonpaysNetwork();
  const lat = num(b.latitude), lng = num(b.longitude), driverId = num(b.driverId);
  if (lat == null || lng == null || driverId == null) return { success: false, error: 'Position et chauffeur requis.' };
  const open = (await db.query(`SELECT id FROM taxi_rides WHERE client_id=$1 AND status IN ('requested','accepted')`, [userId])).rows[0];
  if (open) return { success: false, error: 'Vous avez déjà une course en cours.' };
  const d = (await db.query(`SELECT 1 FROM taxi_drivers WHERE user_id=$1 AND status='approved' AND is_online`, [driverId])).rows[0];
  if (!d) return { success: false, error: "Ce chauffeur n'est plus disponible." };
  const r = await db.query(`INSERT INTO taxi_rides(client_id,driver_id,pickup_lat,pickup_lng,pickup_label,dest_label) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [userId, driverId, lat, lng, String(b.pickupLabel || '').slice(0, 300) || null, String(b.destLabel || '').slice(0, 300) || null]);
  return { success: true, rideId: r.rows[0].id };
}

export async function rideStatus(userId: number, rideId: number) {
  await ensureMonpaysNetwork();
  const r = (await db.query(`SELECT r.id, r.status, d.full_name, d.vehicle_model, d.vehicle_color, d.plate, d.phone, d.last_lat, d.last_lng
    FROM taxi_rides r JOIN taxi_drivers d ON d.user_id=r.driver_id WHERE r.id=$1 AND r.client_id=$2`, [rideId, userId])).rows[0];
  if (!r) return { success: false, error: 'Course introuvable.' };
  const accepted = r.status === 'accepted';
  return { success: true, status: r.status, driver: { name: r.full_name, vehicle: [r.vehicle_model, r.vehicle_color].filter(Boolean).join(' · '), plate: r.plate, phone: accepted ? r.phone : null, latitude: r.last_lat, longitude: r.last_lng } };
}

/** Le client annule, ou le chauffeur accepte / refuse / termine. */
export async function rideAction(userId: number, rideId: number, action: string) {
  await ensureMonpaysNetwork();
  const r = (await db.query('SELECT * FROM taxi_rides WHERE id=$1', [rideId])).rows[0];
  if (!r) return { success: false, error: 'Course introuvable.' };
  const isClient = r.client_id === userId, isDriver = r.driver_id === userId;
  let next: string | null = null;
  if (action === 'cancel' && isClient && ['requested', 'accepted'].includes(r.status)) next = 'cancelled';
  else if (action === 'accept' && isDriver && r.status === 'requested') next = 'accepted';
  else if (action === 'decline' && isDriver && r.status === 'requested') next = 'declined';
  else if (action === 'complete' && isDriver && r.status === 'accepted') next = 'completed';
  if (!next) return { success: false, error: 'Action impossible pour cette course.' };
  await db.query('UPDATE taxi_rides SET status=$2, updated_at=NOW() WHERE id=$1', [rideId, next]);
  if (next === 'completed') await db.query('UPDATE taxi_drivers SET rides_count=rides_count+1 WHERE user_id=$1', [r.driver_id]);
  return { success: true, status: next };
}

export async function listDrivers(status?: string) {
  await ensureMonpaysNetwork();
  return (await db.query(`SELECT user_id, country_code, full_name, phone, vehicle_model, vehicle_color, plate, license_number, id_number, status, reject_reason, is_online, last_seen, rides_count, created_at
    FROM taxi_drivers WHERE ($1::text IS NULL OR status=$1) ORDER BY created_at DESC LIMIT 300`, [status || null])).rows;
}

export async function reviewDriver(userId: number, action: 'approve' | 'reject' | 'suspend', reason?: string) {
  await ensureMonpaysNetwork();
  if (action === 'approve') await db.query(`UPDATE taxi_drivers SET status='approved', approved_at=NOW(), reject_reason=NULL WHERE user_id=$1`, [userId]);
  else if (action === 'reject') await db.query(`UPDATE taxi_drivers SET status='rejected', is_online=FALSE, reject_reason=$2 WHERE user_id=$1`, [userId, String(reason || '').slice(0, 300) || null]);
  else await db.query(`UPDATE taxi_drivers SET status='suspended', is_online=FALSE WHERE user_id=$1`, [userId]);
  return { success: true };
}
