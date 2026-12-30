import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { requireJojoUser, jojoFail } from '@/lib/jojo-mobile';
import { countryToCode } from '@/lib/utils';

export const dynamic = 'force-dynamic';

/** Devise locale et taux USD→devise du pays de l'utilisateur, lus dans exchange_rates (jamais codés en dur). */
export async function GET() {
  try {
    const { user, error } = await requireJojoUser();
    if (error) return error;
    const { rows: u } = await db.query('SELECT country FROM users WHERE id=$1', [user.id]);
    const code = countryToCode(u[0]?.country || user.country);
    if (!code) return NextResponse.json({ success: true, currency: null, rate: 1 });
    const { rows } = await db.query(
      "SELECT to_currency, rate FROM exchange_rates WHERE country_code=$1 AND UPPER(from_currency)='USD' AND UPPER(to_currency)<>'USD' AND rate>0 ORDER BY (UPPER(to_currency)='EUR') ASC, to_currency ASC LIMIT 1",
      [code]);
    if (!rows[0]) return NextResponse.json({ success: true, currency: null, rate: 1 });
    return NextResponse.json({ success: true, currency: String(rows[0].to_currency).toUpperCase(), rate: Number(rows[0].rate) });
  } catch (e: any) { return jojoFail('Impossible de charger la devise locale.', 500); }
}
