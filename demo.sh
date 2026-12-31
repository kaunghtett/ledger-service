#!/usr/bin/env bash
# A short tour of the ledger through its public API. Start it first: docker compose up --build
# Needs curl and jq. Use PAUSE=2 ./demo.sh to wait two seconds before each step.
set -euo pipefail

API=${API:-http://localhost:3000}
RUN="demo-$(date +%s)-$$"

post() { # path, body, [idempotency key]
  curl -sS "$API$1" -H 'Content-Type: application/json' -H "Idempotency-Key: ${3:-none}" -d "$2"
}
open_account() { # name, type
  post /accounts "{\"name\":\"$1\",\"type\":\"$2\",\"currency\":\"USD\"}" | jq -r .id
}
transfer() { # from, to, amount in cents, idempotency key
  post /transfers \
    "{\"fromAccountId\":\"$1\",\"toAccountId\":\"$2\",\"amount\":\"$3\",\"currency\":\"USD\"}" "$4"
}
balance() { curl -sS "$API/accounts/$1" | jq -r .balance; }
dollars() { awk -v cents="$1" 'BEGIN { printf "%s$%.2f", (cents < 0 ? "-" : ""), (cents < 0 ? -cents : cents) / 100 }'; }
say() { sleep "${PAUSE:-0}"; printf '\n\033[1m%s\033[0m\n' "$*"; }

show_postings() { # reads a transaction from stdin
  jq -r '.postings[] | [.accountId, .amount, .balanceAfter] | @tsv' |
    while read -r account amount after; do
      name=Bob
      [ "$account" = "$ALICE" ] && name=Alice
      sign=+
      [ "$amount" -lt 0 ] && sign=
      printf '   %-6s %9s   balance %s\n' "$name" "$sign$(dollars "$amount")" "$(dollars "$after")"
    done
}

BANK=$(open_account 'Cash in' system)
ALICE=$(open_account Alice customer)
BOB=$(open_account Bob customer)
transfer "$BANK" "$ALICE" 30000 "$RUN-pay-in" >/dev/null
say "Alice has $(dollars "$(balance "$ALICE")"). Bob has $(dollars "$(balance "$BOB")")."

say '1. Alice sends Bob $25. The ledger writes two lines that add up to zero.'
FIRST=$(transfer "$ALICE" "$BOB" 2500 "$RUN-lunch")
show_postings <<<"$FIRST"

say '2. The connection drops, so the app sends the same payment again.'
AGAIN=$(transfer "$ALICE" "$BOB" 2500 "$RUN-lunch")
if [ "$(jq -r .id <<<"$AGAIN")" = "$(jq -r .id <<<"$FIRST")" ]; then
  echo "   Same payment returned, no money moved. Alice still has $(dollars "$(balance "$ALICE")")."
else
  echo '   Paid twice! This should never happen.'
fi

BEFORE=$(balance "$ALICE")
say "3. 50 payments of \$10 arrive together. Alice can afford $((BEFORE / 1000))."
RESULTS=$(
  for i in $(seq 50); do transfer "$ALICE" "$BOB" 1000 "$RUN-rush-$i" | jq -r '.code // "ACCEPTED"' & done
  wait
)
echo "$RESULTS" | sort | uniq -c | while read -r count result; do printf '   %-19s %s\n' "$result" "$count"; done
echo "   Alice has $(dollars "$(balance "$ALICE")")."

say '4. The $25 was a mistake. Nothing is deleted: an opposite payment is added.'
post "/transfers/$(jq -r .id <<<"$FIRST")/reversal" '{}' "$RUN-undo" | show_postings

say '5. Add up the full history again and compare it with every balance.'
curl -sS "$API/reconciliation" | jq -r 'if .balanced then "   Everything matches." else "   Mismatch found: \(.)" end'
echo
