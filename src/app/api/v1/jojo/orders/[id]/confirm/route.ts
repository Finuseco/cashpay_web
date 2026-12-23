import { NextRequest, NextResponse } from 'next/server';
import { confirmOrderReception } from '@/lib/actions/shopping.actions';
import { requireJojoUser, jojoFail } from '@/lib/jojo-mobile';

export const dynamic = 'force-dynamic';

// POST : confirmer la réception d'une commande
export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const { error } = await requireJojoUser();
    if (error) return error;
    const res = await confirmOrderReception(params.id);
    if (!res.success) return jojoFail(res.error || 'Erreur.');
    return NextResponse.json({ success: true });
  } catch (e: any) {
    return jojoFail(e?.message || 'Erreur.', 500);
  }
}
