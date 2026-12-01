import { db } from '@/lib/db';
import { failure, json } from '@/lib/card-terminal/http';
import { getCardProvider } from '@/lib/card-terminal/provider';
import { applyProviderEvent } from '@/lib/card-terminal/service';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const provider = getCardProvider();
    if (!provider) return json({ success: false, error: 'Non configuré.' }, 503);

    const event = await provider.verifyEvent(await request.text(), request.headers);
    if (!event) return json({ success: false, error: 'Signature invalide.' }, 401);

    const result = await applyProviderEvent(db, provider.name, event);
    return json({ success: true, ...result });
  } catch (error) {
    return failure(error);
  }
}
