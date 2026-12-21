const { connectTestDB, clearDB, closeDB } = require('./helpers/db'); // dotenv yahin se load hota hai
const { Payment } = require('../src/modules/payments/payment.model');
const { IdempotencyRecord } = require('../src/modules/idempotency/idempotency.model');
const { PaymentEvent } = require('../src/modules/events/payment-event.model');
const { LedgerTransaction } = require('../src/modules/ledger/ledger-transaction.model');
const { LedgerEntry } = require('../src/modules/ledger/ledger-entry.model');
const { createPayment } = require('../src/modules/payments/payment.service');
const { getEvents } = require('../src/modules/events/event.service');
const { rebuildPayment } = require('../src/modules/events/projection');
const { createGateway } = require('../src/modules/gateways/gateway.simulator');
const { GatewayError } = require('../src/modules/gateways/gateway-error');
const { createRedisConnection } = require('../src/config/redis');
const { createPaymentQueue, enqueuePayment } = require('../src/modules/queue/payment.queue');
const { createPaymentWorker } = require('../src/modules/queue/payment.worker');

jest.setTimeout(20000);

// Har run ka alag prefix: asli queue ya purane runs ke jobs se koi takraav nahi
const prefix = `paypulse-test-${process.pid}-${Date.now()}`;

let connection;
let queue;

beforeAll(async () => {
  await connectTestDB();
  await Payment.init();
  await IdempotencyRecord.init();
  await PaymentEvent.init();
  await LedgerTransaction.init();
  await LedgerEntry.init();
  connection = createRedisConnection();
  // Tests ke liye: 3 koshishein aur chhota backoff (50ms, 100ms), taaki jaldi nipte
  queue = createPaymentQueue({ connection, prefix, maxAttempts: 3, backoffDelayMs: 50 });
}, 15000);

beforeEach(clearDB);

afterAll(async () => {
  await queue.obliterate({ force: true });
  await queue.close();
  await connection.quit();
  await closeDB();
});

const base = {
  latencyMs: [10, 20],
  timeoutMs: 3000,
  downRate: 0,
  timeoutRate: 0,
  failureRate: 0,
  declineRate: 0,
  processedOnTimeoutRate: 0,
};

const makeGateway = (overrides = {}) =>
  createGateway({
    name: 'T',
    profile: { ...base, ...overrides },
    rng: () => 0.5,
    sleep: jest.fn().mockResolvedValue(),
  });

let keyCounter = 0;
async function newPayment(amount = 49900) {
  const { body } = await createPayment({
    merchantId: 'm1',
    key: `q-${++keyCounter}`,
    body: { amount },
  });
  return body.id;
}

const types = async (id) => (await getEvents(id)).map((e) => e.type);
const stateOf = async (id) => rebuildPayment(await getEvents(id));

// Condition sach hone tak intezaar. Nahi hui to timeout par error.
async function waitFor(check, { timeout = 8000, interval = 50 } = {}) {
  const start = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

describe('payment queue with a worker', () => {
  let handle;
  let currentGateway;

  beforeEach(() => {
    currentGateway = makeGateway();
    handle = createPaymentWorker({
      connection,
      prefix,
      gatewayFor: () => currentGateway,
      concurrency: 2,
    });
  });

  afterEach(async () => {
    await handle.worker.close(); // chal rahe job ko khatam hone do
    await queue.obliterate({ force: true });
    await handle.dlq.obliterate({ force: true });
    await handle.dlq.close();
  });

  it('processes a queued payment end to end', async () => {
    const id = await newPayment();
    await enqueuePayment(queue, id);

    await waitFor(async () => (await stateOf(id)).status === 'SUCCESS');
    expect(await types(id)).toEqual(['PaymentCreated', 'PaymentProcessingStarted', 'PaymentSucceeded']);
    expect(await LedgerTransaction.countDocuments()).toBe(1);
    await waitFor(async () => (await queue.getCompletedCount()) === 1);
  });

  it('retries a failing gateway with backoff and then succeeds', async () => {
    const real = makeGateway();
    let calls = 0;
    // Pehli 2 baar fail, teesri baar sahi gateway
    currentGateway = {
      name: 'T',
      charge: async (payment) => {
        calls += 1;
        if (calls <= 2) {
          throw new GatewayError('GATEWAY_FAILURE', 'flaky', { retryable: true });
        }
        return real.charge(payment);
      },
    };

    const id = await newPayment();
    await enqueuePayment(queue, id);

    await waitFor(async () => (await stateOf(id)).status === 'SUCCESS');
    expect(calls).toBe(3);
    expect((await stateOf(id)).retryCount).toBe(2);
    expect(await LedgerTransaction.countDocuments()).toBe(1);
  });

  it('moves a payment to the DLQ after all attempts fail', async () => {
    currentGateway = makeGateway({ failureRate: 1 });
    const id = await newPayment();
    await enqueuePayment(queue, id);

    await waitFor(async () => (await stateOf(id)).status === 'FAILED');
    expect(await types(id)).toEqual([
      'PaymentCreated',
      'PaymentProcessingStarted',
      'PaymentRetryScheduled',
      'PaymentProcessingStarted',
      'PaymentRetryScheduled',
      'PaymentProcessingStarted',
      'PaymentFailed',
    ]);

    const dead = await waitFor(async () => {
      const jobs = await handle.dlq.getWaiting();
      return jobs.length ? jobs : null;
    });
    expect(dead).toHaveLength(1);
    expect(dead[0].data).toMatchObject({ paymentId: id, code: 'GATEWAY_FAILURE', attempts: 3 });
    expect(await LedgerTransaction.countDocuments()).toBe(0);
  });

  it('does not retry or dead-letter a declined payment', async () => {
    currentGateway = makeGateway({ declineRate: 1 });
    const id = await newPayment();
    await enqueuePayment(queue, id);

    await waitFor(async () => (await stateOf(id)).status === 'FAILED');
    await new Promise((resolve) => setTimeout(resolve, 300)); // DLQ mein kuch aaye to dikhe

    expect(await types(id)).toEqual(['PaymentCreated', 'PaymentProcessingStarted', 'PaymentFailed']);
    expect(await handle.dlq.getWaitingCount()).toBe(0);
    expect(await queue.getFailedCount()).toBe(0);
  });
});

describe('payment queue without a worker', () => {
  afterEach(async () => {
    await queue.obliterate({ force: true });
  });

  it('keeps one job per payment even when enqueued twice', async () => {
    const id = await newPayment();
    await enqueuePayment(queue, id);
    await enqueuePayment(queue, id);

    const counts = await queue.getJobCounts('waiting', 'delayed', 'active');
    expect(counts.waiting + counts.delayed + counts.active).toBe(1);
  });

  it('uses exponential backoff and the configured number of attempts', async () => {
    const job = await enqueuePayment(queue, await newPayment());
    expect(job.opts.attempts).toBe(3);
    expect(job.opts.backoff).toEqual({ type: 'exponential', delay: 50 });
  });
});