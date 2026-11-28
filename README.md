# CashPay All App

This is a NextJS starter.

To get started, take a look at src/app/page.tsx.

## Mobile Money RDC

Le backend Web exécute les paiements et tient le registre. Les routes Android et partenaires de `cashpay-api` appellent le backend Web avec un jeton interne. Les deux services doivent lire la même base de portefeuilles et de transactions. Déployer le backend Web avant l’API, puis le portail développeur. Les variables serveur existantes `USER_JWT_SECRET` et `ONCHAT_HMAC_SECRET` doivent être définies sur l’API pour les routes Android.

1. Générer une valeur aléatoire pour le jeton partagé avec `python3 -c 'import secrets; print(secrets.token_urlsafe(48))'`. Saisir la même valeur sur les deux serveurs. Les valeurs saisies au clavier ne sont pas affichées.
2. Ajouter les paramètres au fichier réellement chargé par chaque service. Le script conserve les entrées existantes.

   ```bash
   python3 scripts/add-mobile-money-env.py web /chemin/vers/env-web
   python3 scripts/add-mobile-money-env.py api /chemin/vers/env-api
   ```

3. Configurer le callback HTTPS du projet en `https://<backend-web>/api/webhooks/mobile-money`. Sur le serveur Web, configurer la [tâche de rapprochement](scripts/cron/wonya-payments.cron) avec `CASH_PAY_APP_URL` et la même valeur d’`INTERNAL_JOB_SECRET` que celle chargée par le service.
4. Optionnellement, appliquer l’index de rapprochement avec `psql -X -v ON_ERROR_STOP=1 -f migrations/20261127_mobile_money_pending_index.sql` depuis le dépôt Web, avec la connexion PostgreSQL habituelle. Le registre utilise les tables existantes.

Un 202 signifie que le paiement est en attente. Conserver la même valeur d’`Idempotency-Key` ou la même référence commerciale lors d’une reprise. Utiliser la référence CashPay pour consulter le résultat. Si le rapprochement signale un paiement sans identifiant distant et que le callback n’arrive pas, retrouver l’identifiant dans la console et appeler `POST /api/internal/jobs/mobile-money-payments?id=<id>` avec l’en-tête `x-internal-job-secret`.

### Suivi des dépôts Mobile Money RDC

Avant de déployer, appliquer `migrations/20261128_mobile_money_deposit_attempts.sql` dans la base partagée. Les demandes sont enregistrées séparément du registre financier. Une confirmation de succès inscrit la transaction et crédite le portefeuille dans la même transaction SQL. Les anciens dépôts encore en cours restent rapprochés.
