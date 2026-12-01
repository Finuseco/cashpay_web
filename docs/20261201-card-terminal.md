# Paiement par carte sur terminal agent (NFC / puce)

## Principe de sécurité
- La carte (sans contact ou insérée) et le PIN sont lus **uniquement par le SDK certifié** du terminal ou du prestataire (EMV, PCI PTS / MPoC).
- Ni l'application ni CashPay Web ne reçoivent le numéro de carte, le CVV, le PIN ou la piste. Ces champs sont refusés.
- L'agent n'est crédité que sur un événement `captured` signé par le prestataire. Une réponse de l'application n'est jamais une preuve de paiement.

## État
**Désactivé** tant qu'aucun prestataire n'est branché (`src/lib/card-terminal/provider.ts`). La création répond 503.

## Routes (agent actif, `Authorization: Bearer <token>`)
| Méthode | Route | Rôle |
|---|---|---|
| GET | `/api/v1/agent/card-terminal/config` | `enabled`, devises, frais |
| POST | `/api/v1/agent/card-terminal/payments` | Créer une demande (`Idempotency-Key` obligatoire) |
| GET | `/api/v1/agent/card-terminal/payments` | 50 derniers paiements |
| GET | `/api/v1/agent/card-terminal/payments/{id}` | Suivre le statut |
| POST | `/api/v1/agent/card-terminal/payments/{id}/cancel` | Annuler avant lecture de la carte |
| POST | `/api/webhooks/card-terminal` | Confirmation signée du prestataire |

Création : `{"amount":"25.00","currency":"USD","description":"Courses","terminalId":"TPE-01"}`
Réponse : `{"success":true,"payment":{...},"session":{...}}` (`session` = données pour le SDK du terminal).

## Statuts
`created` → `authorized` → `completed` ; `declined`, `cancelled`, `expired` (10 min sans réponse), `review` (incohérence ou rejet après crédit : aucun mouvement automatique, traitement manuel).

## Mise en service
1. Appliquer `migrations/20261201_card_terminal_payments.sql`.
2. Vérifier que le type `DP_CARD` existe pour la table `transactions`.
3. Brancher l'adaptateur du prestataire, puis définir `CARD_TERMINAL_PROVIDER` (et `CARD_TERMINAL_FEE_PERCENT`, 0 par défaut).

## Côté Wallet Best (étape suivante)
Écran agent « Encaisser par carte » : montant → créer la demande → lancer le SDK avec `session` → interroger le statut → reçu. Ne pas afficher « payé » avant `completed`.

## Hors périmètre
Le **retrait d'espèces** par carte demande une autorisation spécifique de l'acquéreur ; il n'est pas couvert ici.
