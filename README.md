# PayPulse

![CI](https://github.com/Tehseenmulla/PayPulse/actions/workflows/ci.yml/badge.svg)

A payment reliability simulation: three simulated gateways, an adaptive router, circuit breakers, retries with a dead letter queue, a double-entry ledger, and a "Failure Lab" dashboard where you can break gateways and watch the system react.

> **Educational project. No real money, no real cards, no real payment data.**

## What it does

A payment goes through a pipeline built to survive failures:

1. `POST /payments` with an `Idempotency-Key`. The same key and body returns the original payment; the same key with a different body is rejected with `409`.
2. The payment and its first event are written in one MongoDB transaction, together with an **outbox** message. A relay publishes that message to a **BullMQ** queue, so a crash can never leave a payment saved but never queued.
3. A worker asks the **router** for a gateway. The router scores each gateway on observed success rate and latency (blended with a prior, so one early failure counts), and sometimes explores a lower-scored gateway to learn if it recovered.
4. Every gateway sits behind a **circuit breaker** (CLOSED, OPEN, HALF_OPEN). After 5 consecutive failures it opens; after 10 seconds it lets one test request through.
5. Failures retry with exponential backoff (5 attempts). A payment that runs out of retries lands in the **dead letter queue**.
6. A successful payment posts a **double-entry ledger** settlement in the same transaction as the status change.

## Design decisions worth reading

- **Event sourcing.** A payment's state is rebuilt from an append-only event stream. A unique index on `(paymentId, sequence)` rejects concurrent writers.
- **Timeouts are not failures.** A timeout may have charged the customer, so the money position becomes `UNCERTAIN` and the retry is pinned to the gateway that timed out, to avoid a double charge.
- **Immutable ledger.** Entries are never edited. Debits equal credits for every transaction, and a unique `postingKey` stops a payment from settling twice.
- **Payment autopsy.** `GET /payments/:id/autopsy` is a rule-based report (no ML): what happened, whether the money is safe (`SETTLED`, `SAFE_NOT_CHARGED`, `UNCERTAIN`, `AT_RISK`), and what to do next.
- **Safe replay.** `POST /payments/:id/replay` re-runs a `FAILED` payment only if the failure was a gateway outage and the customer was not charged. Declines and uncertain timeouts are refused. FAILED stays terminal except through one audited `PaymentReplayed` event.

## Run it

Requires Docker.

```bash
docker compose up -d --build
```
After the containers start, open `http://localhost:8080` in your browser for the dashboard. The backend API listens on `http://localhost:5001`. These addresses only work on your own machine while the stack is running; they are not public links.

```bash
curl -X POST http://localhost:5001/payments \
  -H "Content-Type: application/json" \
  -H "X-Merchant-Id: m1" \
  -H "Idempotency-Key: demo-1" \
  -d '{"amount": 49900}'
```

`amount` is an integer in paise (`49900` = ₹499.00).

## Tests

```bash
cd backend && npm test
```

24 suites, 216 tests, run on every push by GitHub Actions against a real MongoDB replica set and Redis.

## Verified on the running Docker stack

- Same `Idempotency-Key` and body returns the original payment (`Idempotent-Replay: true`); same key with a different body returns `409`.
- With all three gateways down, every circuit goes `CLOSED -> OPEN`, test requests cycle `OPEN -> HALF_OPEN -> OPEN`, and after the gateways recover the circuits return to `CLOSED`.
- Payments that exhaust retries appear in the dead letter queue; the autopsy reports `SAFE_NOT_CHARGED`.
- A payment that failed on 25 Dec was replayed and settled: status `SUCCESS`, ledger transaction count +1, total debits still equal total credits.

## Screenshots

Failure Lab with all three gateways failing: every circuit breaker is open, and the autopsy panel shows the payment failed after 5 attempts with the customer not charged.

![Failure Lab and payment autopsy](docs/images/failure-lab.png)

## Known limitations

- The admin routes (`/admin/routing`) and the `X-Merchant-Id` header have no real authentication yet.
- <<< verify >>> Router statistics live in memory and reset when the backend restarts.
- Reconciliation, anomaly detection and metrics dashboards are not built yet.

## Stack

Node.js, Express 5, MongoDB (Mongoose, transactions), Redis, BullMQ, React (Vite), nginx, Docker Compose, Jest, Supertest, GitHub Actions.