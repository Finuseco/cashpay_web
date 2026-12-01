import { db } from '@/lib/db';
import { agentRoute, json } from '@/lib/card-terminal/http';
import { getCardProvider } from '@/lib/card-terminal/provider';
import {
  CardTerminalError, createPayment, listPayments, publicPayment,
} from '@/lib/card-terminal/service';

export const dynamic = 'force-dynamic';

export async function GET() {
  return agentRoute(async (agent) =>
    json({ success: true, payments: (await listPayments(db, agent.id)).map(publicPayment) }));
}

export async function POST(request: Request) {
  return agentRoute(async (agent) => {
    const provider = getCardProvider();
    if (!provider) throw new CardTerminalError('Paiement par carte pas encore activé.', 503);

    const body = await request.json().catch(() => null);
    const { payment, created } = await createPayment(
      db, agent, provider.name, body,
      request.headers.get('Idempotency-Key') || '',
      Number(process.env.CARD_TERMINAL_FEE_PERCENT || 0),
    );
    const view = publicPayment(payment);
    const session = view.status === 'created'
      ? await provider.createSession({
          reference: view.reference,
          amount: Number(payment.amount).toFixed(2),
          currency: view.currency,
        })
      : null;
    return json({ success: true, payment: view, session }, created ? 201 : 200);
  });
}
