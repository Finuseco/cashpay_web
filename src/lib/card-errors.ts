/**
 * Messages d'erreur « cartes » présentables à l'utilisateur.
 * Règle : jamais de nom de prestataire, de route, de code technique ni de message d'API dans l'application ou le site.
 * Le détail réel est écrit dans les journaux du serveur uniquement.
 */
import { FYATUError } from '@/services/fyatu';

const TECHNICAL = /fyatu|marqeta|\bapi\b|token|jwt|bearer|https?:|\/api\/|webhook|endpoint|provider|prestataire|\bbin\b|sql|relation |column|constraint|ECONN|ETIMEDOUT|fetch|timeout|undefined|null|stack|idempot|FYATU_|_ERROR|INTERNAL|SCOPE|CARD_[A-Z_]{3,}/i;

export function cardErrorMessage(error: any, fallback = 'Impossible de traiter votre demande de carte pour le moment. Veuillez réessayer dans quelques instants.'): string {
    const raw = String(error?.message || '');
    const isProvider = error instanceof FYATUError || error?.name === 'FYATUError';
    if (isProvider || TECHNICAL.test(raw)) {
        console.error('[Carte] erreur masquée à l’utilisateur :', isProvider ? `${error.errorCode} ${error.status}` : '', raw);
        const status = Number(error?.status || 0);
        const code = String(error?.errorCode || '');
        if (/INSUFFICIENT_PROGRAM|PROGRAM_BALANCE/.test(code)) return 'Le service carte est momentanément indisponible. Veuillez réessayer plus tard.';
        if (status >= 500 || status === 429 || status === 0 || /NETWORK|AUTH|CONFIG|UNAVAILABLE/.test(code)) return 'Le service carte est momentanément indisponible. Veuillez réessayer dans quelques instants.';
        if (/KYC|CARDHOLDER|IDENTITY/.test(code)) return 'Votre profil doit être complété et vérifié avant de pouvoir utiliser une carte.';
        if (status === 404) return 'Carte introuvable.';
        return fallback;
    }
    return raw || fallback;
}
