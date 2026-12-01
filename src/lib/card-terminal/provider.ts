import type { CardEvent } from './service';

/**
 * Contrat d'un prestataire d'acquisition carte (terminal / SoftPOS).
 * Aucun prestataire n'est encore branché : les paiements restent désactivés.
 * L'adaptateur sera écrit à partir de la documentation officielle du prestataire.
 */
export type CardProvider = {
  name: string;
  /** Données nécessaires au SDK du terminal pour démarrer ce paiement (jamais de secret serveur). */
  createSession(payment: { reference: string; amount: string; currency: string }): Promise<Record<string, unknown>>;
  /** Vérifie la signature sur le corps brut ; renvoie null si elle est invalide. */
  verifyEvent(rawBody: string, headers: Headers): Promise<CardEvent | null>;
};

const providers: Record<string, CardProvider> = {};

export function getCardProvider(): CardProvider | null {
  return providers[process.env.CARD_TERMINAL_PROVIDER || ''] ?? null;
}
