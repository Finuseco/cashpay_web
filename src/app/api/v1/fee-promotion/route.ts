import { NextResponse } from 'next/server';
import { activePromotionRate } from '@/lib/fee-promotion';
export const dynamic = 'force-dynamic';

/** Promotion de frais en cours (publique, aucune donnée personnelle) : taux en % ou null. */
export async function GET() {
  const [transfer, withdrawal, deposit] = await Promise.all([
    activePromotionRate('transfer'), activePromotionRate('withdrawal'), activePromotionRate('deposit'),
  ]);
  return NextResponse.json(
    { success: true, active: [transfer, withdrawal, deposit].some((r) => r !== null), transfer, withdrawal, deposit },
    { headers: { 'Cache-Control': 'public, max-age=15' } },
  );
}
