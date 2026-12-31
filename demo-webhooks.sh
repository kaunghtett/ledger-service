#!/usr/bin/env bash
# Shows a merchant being told about payments, also after it was offline.
# Start the service first: docker compose up --build
# Needs curl, jq and Docker Compose.
set -euo pipefail

API=${API:-http://localhost:3000}
RUN="webhooks-$(date +%s)-$$"

call() { # method, path, body, [idempotency key]
  curl -sS -X "$1" "$API$2" -H 'Content-Type: application/json' -H "Idempotency-Key: ${4:-none}" -d "$3"
}
open_account() { # name, type
  call POST /accounts "{\"name\":\"$1\",\"type\":\"$2\",\"currency\":\"USD\"}" | jq -r .id
}
pay() { # from, to, amount in cents, idempotency key
  call POST /transfers \
    "{\"fromAccountId\":\"$1\",\"toAccountId\":\"$2\",\"amount\":\"$3\",\"currency\":\"USD\"}" "$4" |
    jq -r '"   Payment saved: \(.id)"'
}
latest() { curl -sS "$API/accounts/$SHOP/webhook-deliveries" | jq -r ".[0].$1"; }
wait_until() { # field, expected value
  for _ in $(seq 60); do
    [ "$(latest "$1")" = "$2" ] && return
    sleep 0.5
  done
  echo "   Gave up waiting for $1 to be $2" >&2
  exit 1
}
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
merchant() { docker compose --profile demo "$@" merchant >/dev/null 2>&1; }
merchant_log() { docker compose --profile demo logs --no-log-prefix merchant | tail -1 | sed 's/^/   /'; }

trap 'merchant rm --stop --force' EXIT

BANK=$(open_account 'Cash in' system)
ALICE=$(open_account Alice customer)
SHOP=$(open_account 'Coffee shop' customer)
pay "$BANK" "$ALICE" 10000 "$RUN-pay-in" >/dev/null

say '1. The shop registers its address and gets a secret for checking signatures.'
WEBHOOK_SECRET=$(call PUT "/accounts/$SHOP/webhook" '{"url":"http://merchant:4000/"}' | jq -r .secret)
export WEBHOOK_SECRET
merchant up --detach --force-recreate
echo '   Registered.'

say '2. Alice pays the shop $4.50. The shop is told, and checks the signature.'
pay "$ALICE" "$SHOP" 450 "$RUN-coffee"
wait_until status delivered
merchant_log

say '3. The shop goes offline. Alice can still pay.'
merchant stop --timeout 1
pay "$ALICE" "$SHOP" 300 "$RUN-tea"
for _ in $(seq 20); do [ "$(latest lastError)" != null ] && break; sleep 0.5; done
echo "   Message is $(latest status) after $(latest attempts) attempt(s): $(latest lastError)"

say '4. The shop comes back, and the next attempt gets through.'
merchant start
wait_until status delivered
merchant_log
echo "   Delivered on attempt $(latest attempts)."
echo
