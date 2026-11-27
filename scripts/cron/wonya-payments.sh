#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="/etc/cashpay-wonya-job.env"
if [[ -f "$ENV_FILE" ]]; then
  set -a
  . "$ENV_FILE"
  set +a
fi

: "${CASH_PAY_APP_URL:?CASH_PAY_APP_URL est obligatoire}"
: "${INTERNAL_JOB_SECRET:?INTERNAL_JOB_SECRET est obligatoire}"

curl --fail --silent --show-error --max-time 50 --request POST \
  --header "x-internal-job-secret: ${INTERNAL_JOB_SECRET}" \
  "${CASH_PAY_APP_URL%/}/api/internal/jobs/mobile-money-payments"
printf '\n'
