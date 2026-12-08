/**
 * Rôles « agent ». GlobalAgent = agent nommé par l'administration : mêmes services
 * que Agent, mais sans abonnement mensuel (il ne peut donc jamais expirer).
 * Les comparaisons sont insensibles à la casse car certaines routes historiques
 * (mobile, USSD) comparent en minuscules.
 */
export const GLOBAL_AGENT_ROLE = 'GlobalAgent' as const;

export function isGlobalAgentRole(role: unknown): boolean {
  return String(role ?? '').trim().toLowerCase() === 'globalagent';
}

/** Agent standard (abonnement) ou Agent global (permanent). */
export function isAgentRole(role: unknown): boolean {
  const r = String(role ?? '').trim().toLowerCase();
  return r === 'agent' || r === 'globalagent';
}

/** Valeurs SQL pour les filtres `role IN (...)` côté serveur. */
export const AGENT_ROLE_VALUES = ['Agent', GLOBAL_AGENT_ROLE] as const;

/** Date sentinelle : fin d'abonnement d'un agent global (jamais atteinte). */
export const GLOBAL_AGENT_PERIOD_END = '2999-12-31T23:59:59.000Z';
