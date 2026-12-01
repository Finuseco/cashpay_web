import { db } from '@/lib/db';
import { agentRoute, json } from '@/lib/card-terminal/http';
import { cancelPayment, publicPayment } from '@/lib/card-terminal/service';

export const dynamic = 'force-dynamic';

export async function POST(_request: Request, { params }: { params: { id: string } }) {
  return agentRoute(async (agent) =>
    json({ success: true, payment: publicPayment(await cancelPayment(db, agent.id, params.id)) }));
}
