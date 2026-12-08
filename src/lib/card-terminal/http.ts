import { isAgentRole } from '@/lib/roles';
import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/actions/user.actions';
import { CardTerminalError } from './service';

const noStore = { 'Cache-Control': 'no-store' };

export function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}

/** Exécute une route réservée aux agents actifs. */
export async function agentRoute(
  handler: (agent: { id: number; id_wallet: string }) => Promise<NextResponse>,
) {
  try {
    const user: any = await getAuthenticatedUser();
    if (!user) return json({ success: false, error: 'Unauthorized' }, 401);
    if (!isAgentRole(user.role) || String(user.status).toLowerCase() !== 'active') {
      return json({ success: false, error: 'Réservé aux agents actifs.' }, 403);
    }
    return await handler({ id: Number(user.id), id_wallet: user.id_wallet });
  } catch (error) {
    return failure(error);
  }
}

export function failure(error: unknown) {
  if (error instanceof CardTerminalError) {
    return json({ success: false, error: error.message }, error.status);
  }
  // Ne jamais journaliser le corps des requêtes de paiement.
  console.error('[Card Terminal]', error instanceof Error ? error.message : 'Erreur inconnue');
  return json({ success: false, error: 'Erreur interne.' }, 500);
}
