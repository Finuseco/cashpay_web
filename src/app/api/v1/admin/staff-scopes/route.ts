import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { ensureStaffScopes } from '@/lib/staff-alerts';
import { logAdminAction } from '@/lib/admin-log';
export const dynamic = 'force-dynamic';

const KINDS = ['tv', 'intl_send', 'intl_claim', 'airtime'];
async function admin() { const u = await getAuthenticatedUser(); return u && u.role === 'Admin' ? u : null; }
const H = { 'Cache-Control': 'private, no-store' };

async function list() {
  await ensureStaffScopes();
  const { rows } = await db.query(`SELECT s.id, s.user_id, s.country, s.services, u.full_name, u.id_wallet, u.email, u.phone
    FROM staff_service_scopes s JOIN users u ON u.id = s.user_id ORDER BY s.country, u.full_name`);
  const { rows: countries } = await db.query('SELECT name FROM countries_list ORDER BY name');
  return { scopes: rows, countries: countries.map((c: any) => c.name), kinds: KINDS };
}

/** Responsables par pays : reçoivent seulement les demandes de leur pays (jamais d'argent à créditer). Admin général uniquement. */
export async function GET() {
  if (!(await admin())) return NextResponse.json({ success: false, error: 'Accès réservé à l’administrateur général.' }, { status: 403 });
  return NextResponse.json({ success: true, ...(await list()) }, { headers: H });
}

export async function PUT(request: NextRequest) {
  const a = await admin();
  if (!a) return NextResponse.json({ success: false, error: 'Accès réservé à l’administrateur général.' }, { status: 403 });
  try {
    const b = await request.json();
    const ident = String(b.identifier || '').trim();
    const country = String(b.country || '').trim();
    const services: string[] = (Array.isArray(b.services) ? b.services : []).filter((x: any) => KINDS.includes(x));
    if (!ident || !country) throw new Error('Utilisateur et pays requis.');
    const ok = await db.query('SELECT name FROM countries_list WHERE LOWER(name)=LOWER($1)', [country]);
    if (!ok.rows.length) throw new Error('Pays inconnu : choisissez dans la liste.');
    const u = await db.query('SELECT id FROM users WHERE id_wallet=$1 OR LOWER(email)=LOWER($1) OR phone=$1', [ident]);
    if (u.rows.length !== 1) throw new Error(u.rows.length ? 'Plusieurs utilisateurs correspondent : utilisez l’identifiant de portefeuille.' : 'Utilisateur introuvable.');
    await ensureStaffScopes();
    await db.query(`INSERT INTO staff_service_scopes(user_id,country,services,created_by) VALUES($1,$2,$3,$4)
      ON CONFLICT (user_id,country) DO UPDATE SET services=EXCLUDED.services`, [u.rows[0].id, ok.rows[0].name, services, a.id]);
    await logAdminAction(Number(a.id), 'scope.set', Number(u.rows[0].id), { country: ok.rows[0].name, services });
    return NextResponse.json({ success: true, ...(await list()) }, { headers: H });
  } catch (e: any) { return NextResponse.json({ success: false, error: e?.message || 'Enregistrement impossible.' }, { status: 400 }); }
}

export async function DELETE(request: NextRequest) {
  const a = await admin();
  if (!a) return NextResponse.json({ success: false, error: 'Accès réservé à l’administrateur général.' }, { status: 403 });
  const id = Number((await request.json()).id);
  await ensureStaffScopes();
  await db.query('DELETE FROM staff_service_scopes WHERE id=$1', [id]);
  await logAdminAction(Number(a.id), 'scope.clear', null, { id });
  return NextResponse.json({ success: true, ...(await list()) }, { headers: H });
}
