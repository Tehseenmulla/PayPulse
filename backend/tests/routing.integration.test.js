const { connectTestDB, clearDB, closeDB } = require('./helpers/db');
const { Payment } = require('../src/modules/payments/payment.model');
const { IdempotencyRecord } = require('../src/modules/idempotency/idempotency.model');
const { PaymentEvent } = require('../src/modules/events/payment-event.model');
const { LedgerTransaction } = require('../src/modules/ledger/ledger-transaction.model');
const { LedgerEntry } = require('../src/modules/ledger/ledger-entry.model');
const { OutboxMessage } = require('../src/modules/outbox/outbox.model');
const { createPayment } = require('../src/modules/payments/payment.service');
const { processPayment } = require('../src/modules/payments/payment.processing');
const { getEvents } = require('../src/modules/events/event.service');
const { rebuildPayment } = require('../src/modules/events/projection');
const { createRouter } = require('../src/modules/routing/router');
const { CircuitBreaker } = require('../src/modules/circuit-breaker/circuit-breaker');
const { GatewayError } = require('../src/modules/gateways/gateway-error');

beforeAll(async () => {
  await connectTestDB();
  await Payment.init();
  await IdempotencyRecord.init();
  await PaymentEvent.init();
  await LedgerTransaction.init();
  await LedgerEntry.init();
  await OutboxMessage.init();
}, 15000);

beforeEach(() => {
  t = 0;
  return clearDB();
});
afterAll(closeDB);

// Nakli ghadi, taaki breaker ka waqt test khud chalaye
let t = 0;
const makeBreaker = (name) =>
  new CircuitBreaker({ name, failureThreshold: 1, openDurationMs: 1000, now: () => t });

const okGateway = (name) => ({
  name,
  charge: jest.fn().mockResolvedValue({
    status: 'SUCCESS',
    gatewayRef: `${name}-1`,
    latencyMs: 100,
    replayed: false,
  }),
  getRecords: () => [],
});

function buildRouter(gateways) {
  const breakers = {};
  for (const name of Object.keys(gateways)) breakers[name] = makeBreaker(name);
  const router = createRouter({ gateways, breakers, rng: () => 0.99 });
  return { router, gateways, breakers };
}

const openBreaker = (breaker) =>
  breaker
    .execute(() => Promise.reject(new GatewayError('GATEWAY_DOWN', 'down', { retryable: true })))
    .catch(() => {});

let keyCounter = 0;
async function newPayment() {
  const { body } = await createPayment({
    merchantId: 'm1',
    key: `ri-${++keyCounter}`,
    body: { amount: 49900 },
  });
  return body.id;
}

const ev = (sequence, type, data = {}) => ({ paymentId: 'p1', sequence, type, data });
const created = ev(1, 'PaymentCreated', { merchantId: 'm1', amount: 49900, currency: 'INR' });

describe('rebuildPayment: timeoutGateway', () => {
  it('is null for a new payment', () => {
    expect(rebuildPayment([created]).timeoutGateway).toBeNull();
  });

  it('remembers the gateway where a timeout happened', () => {
    const state = rebuildPayment([
      created,
      ev(2, 'PaymentProcessingStarted'),
      ev(3, 'PaymentRetryScheduled', { code: 'GATEWAY_TIMEOUT', gateway: 'B' }),
    ]);
    expect(state.timeoutGateway).toBe('B');
  });

  it('keeps that gateway even after a later retry with another cause', () => {
    const state = rebuildPayment([
      created,
      ev(2, 'PaymentProcessingStarted'),
      ev(3, 'PaymentRetryScheduled', { code: 'GATEWAY_TIMEOUT', gateway: 'B' }),
      ev(4, 'PaymentProcessingStarted'),
      ev(5, 'PaymentRetryScheduled', { code: 'GATEWAY_FAILURE', gateway: 'B' }),
    ]);
    expect(state.timeoutGateway).toBe('B');
  });
});

describe('processPayment with a gateway selector', () => {
  it('calls the selector with the payment state and uses the gateway it returns', async () => {
    const id = await newPayment();
    const selector = jest.fn(() => okGateway('T'));

    await processPayment({ paymentId: id, gateway: selector });

    expect(selector).toHaveBeenCalledTimes(1);
    expect(selector.mock.calls[0][0]).toMatchObject({ status: 'CREATED', version: 1 });
    const events = await getEvents(id);
    expect(events[1].data.gateway).toBe('T');
    expect(events[2].data.gateway).toBe('T');
  });

  it('records the routing decision in the started event', async () => {
    const id = await newPayment();
    const { router } = buildRouter({ A: okGateway('A'), B: okGateway('B'), C: okGateway('C') });

    await processPayment({ paymentId: id, gateway: router.gatewayFor });

    const events = await getEvents(id);
    expect(events[1].data.routing).toMatchObject({ mode: 'EXPLOIT' });
    expect(typeof events[1].data.routing.explanation).toBe('string');
    expect(events[2].data.gateway).toBe('A');
  });

  it('skips a gateway whose circuit is open and still completes the payment', async () => {
    const id = await newPayment();
    const { router, gateways, breakers } = buildRouter({
      A: okGateway('A'),
      B: okGateway('B'),
      C: okGateway('C'),
    });
    await openBreaker(breakers.A);

    await processPayment({ paymentId: id, gateway: router.gatewayFor });

    expect(gateways.A.charge).not.toHaveBeenCalled();
    const events = await getEvents(id);
    expect(events[2].data.gateway).toBe('B');
    expect(await LedgerTransaction.countDocuments()).toBe(1);
  });

  it('fails over to another gateway after a failure that cannot have charged', async () => {
    const id = await newPayment();
    const A = {
      name: 'A',
      getRecords: () => [],
      charge: jest
        .fn()
        .mockRejectedValue(new GatewayError('GATEWAY_FAILURE', 'failed', { retryable: true })),
    };
    const { router, gateways } = buildRouter({ A, B: okGateway('B'), C: okGateway('C') });

    await expect(
      processPayment({ paymentId: id, attempt: 1, maxAttempts: 3, gateway: router.gatewayFor })
    ).rejects.toMatchObject({ code: 'GATEWAY_FAILURE' });
    await processPayment({ paymentId: id, attempt: 2, maxAttempts: 3, gateway: router.gatewayFor });

    expect(gateways.A.charge).toHaveBeenCalledTimes(1);
    expect(gateways.B.charge).toHaveBeenCalledTimes(1);
    const events = await getEvents(id);
    expect(events[events.length - 1]).toMatchObject({ type: 'PaymentSucceeded' });
    expect(events[events.length - 1].data.gateway).toBe('B');
  });

  it('pins the retry to the gateway that timed out, even when another one looks better', async () => {
    const id = await newPayment();
    const B = {
      name: 'B',
      getRecords: () => [],
      charge: jest
        .fn()
        .mockRejectedValueOnce(new GatewayError('GATEWAY_TIMEOUT', 'timeout', { retryable: true }))
        .mockResolvedValue({ status: 'SUCCESS', gatewayRef: 'B-1', latencyMs: 100, replayed: true }),
    };
    const { router, gateways, breakers } = buildRouter({ A: okGateway('A'), B, C: okGateway('C') });

    await openBreaker(breakers.A); // A band hai, to B chuna jayega
    await expect(
      processPayment({ paymentId: id, attempt: 1, maxAttempts: 3, gateway: router.gatewayFor })
    ).rejects.toMatchObject({ code: 'GATEWAY_TIMEOUT' });

    // Ab A theek ho gaya aur uska score behtar hai: bina pinning ke router A chunta
    t = 1000;
    for (let i = 0; i < 10; i += 1) router.record('A', { success: true, latencyMs: 50 });
    await processPayment({ paymentId: id, attempt: 2, maxAttempts: 3, gateway: router.gatewayFor });

    const events = await getEvents(id);
    const started = events.filter((e) => e.type === 'PaymentProcessingStarted');
    expect(started[1].data.gateway).toBe('B');
    expect(started[1].data.routing.mode).toBe('PINNED');
    expect(gateways.A.charge).not.toHaveBeenCalled();
    expect(B.charge).toHaveBeenCalledTimes(2);
    expect((await getEvents(id)).pop().type).toBe('PaymentSucceeded');
  });
});