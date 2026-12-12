import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { db } from '@/lib/db';
import { activePromotionRate, resetPromotionCache } from '@/lib/fee-promotion';
export const dynamic = 'force-dynamic';

const CATEGORIES = ['transfer', 'withdrawal', 'deposit'];
const fail = (e: any, status = 400) => NextResponse.json({ success: false, error: e.message }, { status });

async function admin() {
  const user = await getAuthenticatedUser();
  if (!user || user.role !== 'Admin') throw Error('Session Admin requise.');
  return user;
}
const dateOrNull = (v: unknown) => {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const d = new Date(s);
  if (isNaN(+d)) throw Error('Date invalide.');
  return d.toISOString();
};
const timeOr = (v: unknown, fallback: string) => {
  const s = String(v ?? '').trim();
  if (!s) return fallback;
  if (!/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(s)) throw Error('Heure invalide (HH:MM).');
  return s;
};

export async function GET() {
  try {
    await admin();
    const { rows } = await db.query('SELECT * FROM fee_promotions ORDER BY active DESC, id DESC LIMIT 100');
    resetPromotionCache();
    const now = {
      transfer: await activePromotionRate('transfer'),
      withdrawal: await activePromotionRate('withdrawal'),
      deposit: await activePromotionRate('deposit'),
    };
    return NextResponse.json({ success: true, promotions: rows, now }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e: any) { return fail(e, 403); }
}

/** Créer / modifier (id) ; actions : toggle (activer ou désactiver d'un clic), delete. */
export async function POST(request: Request) {
  let user;
  try { user = await admin(); } catch (e: any) { return fail(e, 403); }
  try {
    const b = await request.json();
    const id = b.id ? Number(b.id) : null;
    if (b.action === 'toggle' || b.action === 'delete') {
      if (!id) throw Error('Identifiant manquant.');
      if (b.action === 'delete') await db.query('DELETE FROM fee_promotions WHERE id=$1', [id]);
      else await db.query('UPDATE fee_promotions SET active = NOT active, updated_at = NOW() WHERE id=$1', [id]);
      resetPromotionCache();
      return NextResponse.json({ success: true });
    }
    if (!['manual', 'weekly', 'range'].includes(b.kind)) throw Error('Type de promotion invalide.');
    const name = String(b.name ?? '').trim().slice(0, 120) || (b.kind === 'weekly' ? 'Promotion hebdomadaire' : b.kind === 'range' ? 'Promotion sur une période' : 'Promotion immédiate');
    const rate = Number(b.rate_percent ?? 1);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw Error('Le taux doit être entre 0 et 100 %.');
    const applies = (Array.isArray(b.applies_to) ? b.applies_to : ['transfer', 'withdrawal']).filter((c: string) => CATEGORIES.includes(c));
    if (!applies.length) throw Error('Choisir au moins un type de transaction.');
    let weekdays: number[] | null = null;
    if (b.kind === 'weekly') {
      weekdays = (Array.isArray(b.weekdays) ? b.weekdays : []).map(Number).filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 6);
      if (!weekdays || !weekdays.length) throw Error('Choisir au moins un jour de la semaine.');
    }
    const startsAt = dateOrNull(b.starts_at), endsAt = dateOrNull(b.ends_at);
    if (b.kind === 'range' && (!startsAt || !endsAt)) throw Error('Début et fin requis pour une promotion sur une période.');
    if (startsAt && endsAt && new Date(endsAt) <= new Date(startsAt)) throw Error('La fin doit être après le début.');
    const v = [name, b.kind, b.active === false ? false : true, rate, applies, weekdays,
      timeOr(b.start_time, '00:00'), timeOr(b.end_time, '23:59:59'), startsAt, endsAt];
    if (id) {
      await db.query(
        `UPDATE fee_promotions SET name=$1,kind=$2,active=$3,rate_percent=$4,applies_to=$5,weekdays=$6,start_time=$7,end_time=$8,starts_at=$9,ends_at=$10,updated_at=NOW() WHERE id=$11`,
        [...v, id]);
    } else {
      await db.query(
        `INSERT INTO fee_promotions (name,kind,active,rate_percent,applies_to,weekdays,start_time,end_time,starts_at,ends_at,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [...v, Number(user.id)]);
    }
    resetPromotionCache();
    return NextResponse.json({ success: true });
  } catch (e: any) { return fail(e); }
}
