import { agentRoute, json } from '@/lib/card-terminal/http';
import { getCardProvider } from '@/lib/card-terminal/provider';
import { CARD_CURRENCIES } from '@/lib/card-terminal/service';

export const dynamic = 'force-dynamic';

export async function GET() {
  return agentRoute(async () => {
    const provider = getCardProvider();
    return json({
      success: true,
      enabled: Boolean(provider),
      provider: provider?.name ?? null,
      currencies: [...CARD_CURRENCIES],
      feePercent: Number(process.env.CARD_TERMINAL_FEE_PERCENT || 0),
    });
  });
}
