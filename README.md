# Ledger service

A small double-entry ledger built with NestJS, TypeORM, PostgreSQL and Redis. It moves money between accounts and stays correct when requests arrive twice, arrive together, or fail halfway. Merchants are told about their payments by signed webhooks.

It is a sample written in December 2026 to show the design, not a production system, and is kept small enough to read in one sitting. The parts worth reading are [`ledger.service.ts`](src/ledger/ledger.service.ts), the [database schema](src/database/migrations/1798703220000-initial-schema.ts), the [webhook worker](src/webhooks/webhook-worker.ts) and the [concurrency tests](test/concurrency.test.ts).

## What one payment does

```mermaid
flowchart TB
    R["Alice pays Bob $25"] --> K
    subgraph T["One database transaction: all of it happens, or none of it"]
        K["Save the Idempotency-Key<br/>so a retry is not paid twice"] --> L["Lock both accounts<br/>so nobody spends the same money"]
        L --> A["Alice −$25"]
        L --> B["Bob +$25"]
        A --> S["The two lines add up to zero<br/>Balances and event record updated"]
        B --> S
    end
```

![Terminal recording of demo.sh: a payment, a retry that is not paid twice, 50 payments at once, and a reversal](docs/demo.gif)

This is [`demo.sh`](demo.sh) running against the service. You can run it yourself once the service is up.

## Run it

You need Docker and nothing else.

```bash
docker compose up --build
```

This starts PostgreSQL and Redis, applies the migrations and then starts the webhook worker and the API on <http://localhost:3000>. Interactive API docs are at <http://localhost:3000/docs>. If port 3000 is taken, use `PORT=3001 docker compose up --build`.

Run the tests:

```bash
docker compose run --build --rm test
```

They send real HTTP requests to the real application, backed by real PostgreSQL and Redis. Nothing is mocked.

## Try it

For a guided tour, run `./demo.sh`. To see a merchant being told about payments, also after it was offline, run `./demo-webhooks.sh`. To send requests yourself, start here. All three need [`jq`](https://jqlang.org).

```bash
API=http://localhost:3000
JSON='Content-Type: application/json'

# Money has to come from somewhere: a system account stands for the outside world.
BANK=$(curl -s $API/accounts -H "$JSON" -d '{"name":"Cash in","type":"system","currency":"USD"}' | jq -r .id)
ALICE=$(curl -s $API/accounts -H "$JSON" -d '{"name":"Alice","type":"customer","currency":"USD"}' | jq -r .id)

# Pay in 100.00 USD. Run this line twice: the second call returns the same transfer and moves nothing.
curl -si $API/transfers -H "$JSON" -H "Idempotency-Key: pay-in-$ALICE" \
  -d "{\"fromAccountId\":\"$BANK\",\"toAccountId\":\"$ALICE\",\"amount\":\"10000\",\"currency\":\"USD\"}"

curl -s $API/accounts/$ALICE | jq
curl -s $API/reconciliation | jq
```

| Endpoint | What it does |
| --- | --- |
| `POST /accounts` | Open an account |
| `GET /accounts/:id` | Account and current balance |
| `GET /accounts/:id/entries` | Statement, newest first |
| `POST /transfers` | Move money (needs `Idempotency-Key`) |
| `GET /transfers/:id` | One transaction with its postings |
| `POST /transfers/:id/reversal` | Undo a transfer with an opposite one (needs `Idempotency-Key`) |
| `PUT /accounts/:id/webhook` | Set where a merchant is told about payments, and get a new signing secret |
| `GET /accounts/:id/webhook-deliveries` | The latest 50 messages and what happened to them |
| `POST /webhook-deliveries/:id/resend` | Send a delivered or failed message again |
| `GET /events` | Append-only event record, oldest first |
| `GET /reconciliation` | Rebuild every balance from the postings and compare |

## How a transfer works

Everything from `BEGIN` to `COMMIT` is one database transaction. Redis sits outside it and only answers repeats.

```mermaid
sequenceDiagram
    participant C as Client
    participant A as API
    participant R as Redis
    participant D as PostgreSQL
    C->>A: POST /transfers + Idempotency-Key
    A->>R: Seen this key?
    opt yes
        A->>C: 201 + original transaction
    end
    A->>D: BEGIN
    A->>D: Claim the key (INSERT ... ON CONFLICT DO NOTHING)
    alt key already used
        A->>D: Read the original transaction
    else key is new
        A->>D: Lock both accounts, in id order (FOR UPDATE)
        A->>A: Check currency and funds
        A->>D: Insert transaction, 2 postings and event, update 2 balances
    end
    A->>D: COMMIT (database checks postings add up to zero)
    A->>R: Remember the result for 24 hours
    A->>C: 201 + transaction
```

## How a merchant is told

The payment never waits for the merchant. The message is saved with the payment, and a separate worker sends it.

```mermaid
sequenceDiagram
    participant A as API
    participant D as PostgreSQL
    participant W as Worker
    participant M as Merchant
    A->>D: Save the payment and the message (one transaction)
    W->>D: Take messages that are due (FOR UPDATE SKIP LOCKED)
    W->>M: POST, signed
    alt answers 2xx within 5 seconds
        W->>D: Mark as delivered
    else error or no answer
        W->>D: Try again later, waiting three times longer each time
    end
```

[`examples/merchant.js`](examples/merchant.js) shows the merchant's side: check the signature, ignore repeats, answer quickly.

## Design decisions

**Every movement is recorded twice.** A transfer writes one negative and one positive posting that add up to zero, so money is never created or lost, only moved. PostgreSQL checks this itself with a trigger that runs at commit.

**Balances are stored, and can be rebuilt.** Adding up all postings on every read gets slower as history grows, so each account keeps a running balance, updated in the same transaction as the postings. The cost is a second copy of the truth, which is why `GET /reconciliation` exists: it recalculates every balance from the postings and lists any that differ.

**Accounts are locked before the balance is read.** Without a lock, two transfers can both read 100, both spend it, and both succeed. I chose row locks (`SELECT ... FOR UPDATE`) over the alternatives:

- *Optimistic locking* works well when conflicts are rare. Busy accounts are the normal case in a ledger, and there it turns into repeated retries.
- *`SERIALIZABLE` isolation* is also correct, but every caller must handle serialization failures and retry.

**Locks are always taken in id order.** If A→B locks A first while B→A locks B first, each waits for the other forever. With one fixed order, one of them simply goes second.

**The idempotency key commits together with the transfer.** The key is a primary key, inserted first in the same transaction. If the same request arrives twice at once, the second insert waits for the first to finish, then returns its result. If the first one fails, its key disappears with it and the client can retry. There is no "in progress" status to clean up after a crash. Reusing a key for a different request is refused.

**Redis makes repeats fast, PostgreSQL makes them safe.** A client stuck in a retry loop should not cost a database transaction each time, so finished results are cached in Redis for 24 hours. On my laptop a repeat took about 1.2 ms from Redis and 4.9 ms from PostgreSQL (median, 20 clients at once). The rules that keep this safe:

- *Redis never decides whether money moves.* A miss, an error or no answer within 100 ms all mean "ask PostgreSQL". A common alternative is a Redis lock per key, but a lock can expire or be lost in a failover while the first request is still running, and then the payment runs twice.
- *Results are cached only after the commit.* Caching earlier could promise a payment that is then rolled back.
- *Nothing needs invalidating*, because a posted transaction never changes.

**History is never edited.** Triggers reject `UPDATE`, `DELETE` and `TRUNCATE` on transactions, postings and events. A mistake is corrected with a reversal, so both the mistake and the correction stay visible. A unique constraint allows one reversal per transfer.

**Events are written with the change they describe.** Same transaction, so there is never an event without a transfer or a transfer without an event.

**Webhooks go through an outbox.** Calling the merchant inside the payment would make customers wait for a slow shop. Calling it after the commit would lose the message if the process died in between. So the message is a row in `webhook_deliveries`, inserted in the payment's own transaction: either both exist or neither does. This is event-driven, but not event sourcing: the postings are the source of truth, and balances are not rebuilt from events.

**Webhooks arrive at least once.** If a worker dies after the merchant received a message but before that was recorded, the message is sent again. Nobody can promise exactly once over a network, so each message keeps the same `webhook-id` on every attempt and the merchant can ignore repeats.

**Workers share the queue without a coordinator.** `SKIP LOCKED` lets each worker take different rows. Taking a message also moves its next attempt 30 seconds ahead, so no transaction stays open during the HTTP call, and if the worker crashes another one picks the message up. A message broker such as Kafka would add a system to run without removing the need for the outbox.

**Failed webhooks back off, then stop.** The first retry comes after 30 seconds and each wait is three times longer, with some randomness so that retries do not arrive in waves. After 8 attempts, about 9 to 11 hours, the message is marked `failed` and can be resent by hand.

**Webhook addresses are not trusted.** Merchants choose them, so without a check they could point our server at its own private network. Only `https` is allowed, private addresses are refused at the moment of connecting, and redirects are not followed. The Docker Compose setup turns this off so that the demo works on one machine. Messages are signed as described by [Standard Webhooks](https://www.standardwebhooks.com), and say nothing about the payer or anyone's balance.

**Amounts are whole minor units.** `bigint` in PostgreSQL, `BigInt` in TypeScript and strings in JSON. No floating point anywhere, and no silent rounding above 2^53.

**Migrations are plain SQL.** TypeORM handles the everyday queries. The constraints and triggers that protect the money are easier to review as plain SQL, and they still hold if the application has a bug. Migrations run as a separate step before the API starts, so several API instances never race to migrate.

## When things go wrong

| Situation | Response |
| --- | --- |
| Not enough money | `422 INSUFFICIENT_FUNDS`, nothing written |
| Same key, same request | `201` with the original body and `Idempotency-Replayed: true` |
| Same key, different request | `422 IDEMPOTENCY_KEY_REUSED` |
| Transfer already reversed | `409 ALREADY_REVERSED` |
| Account locked for over 5 seconds | `503 LEDGER_BUSY` with `Retry-After`; safe to retry with the same key |
| Redis is down, slow or empty | Payments and repeats still work, repeats are slower |
| Merchant is offline | Payments still work, the webhook is retried |
| Webhook worker crashes | Another worker, or the restarted one, sends the message after 30 seconds |
| Connection lost before the response | Retry with the same key to learn the outcome |

## What is left out

- **Authentication and authorization.** Anyone who can reach the API can move money. With real users, idempotency keys should also be scoped per client.
- **Busy accounts.** Transfers touching the same account run one at a time. An account in most transfers, such as a fee account, would become the bottleneck. The usual answer is to split it into several sub-accounts.
- **Reading events as a stream.** `GET /events` is a record to read, not a queue. Sequence numbers are handed out before commit, so a reader polling at full speed could see 12 before 11 appears.
- **Webhook order and secrets.** Messages can arrive out of order, for example when an older one is being retried. Signing secrets are stored as plain text; a real system would encrypt them.
- **A restricted database user.** The API connects as the table owner, who could disable the triggers. In production it should use a role that can only `SELECT` and `INSERT` on the history tables.
- **Key expiry.** Idempotency keys are kept forever in PostgreSQL. A scheduled job could delete old ones.
- **Currency exchange.** Both accounts must hold the same currency.

## License

[MIT](LICENSE)
