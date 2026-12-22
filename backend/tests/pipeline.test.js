const { connectTestDB, clearDB, closeDB } = require('./helpers/db');
const { Payment } = require('../src/modules/payments/payment.model');
const { IdempotencyRecord } = require('../src/modules/idempotency/idempotency.model');
const { PaymentEvent } = require('../src/modules/events/payment-event.model');
const { LedgerTransaction } = require('../src/modules/ledger/ledger-transaction.model');
const { LedgerEntry } = require('../src/modules/ledger/ledger-entry.model');
const { OutboxMessage } = require('../src/modules/outbox/outbox.model');
const { createPayment } = require('../src/modules/payments/payment.service');
const { getEvents } = require('../src/modules/events/event.service');
const { rebuildPayment } = require('../src/modules/events/projection');
const { createGateway } = require('../src/modules/gateways/gateway.simulator');
const { createRedisConnection } = require('../src/config/redis');
const { createPaymentQueue, enqueuePayment } = require('../src/modules/queue/payment.queue');
const { createPaymentWorker } = require('../src/modules/queue/payment.worker');
const { publishPending } = require('../src/modules/outbox/outbox.service');
const { publishToQueue } = require('../src/modules/outbox/outbox.relay');

jest.setTimeout(20000);

const prefix = `paypulse-test-pipeline-${process.pid}-${Date.now()}`;

let connection;
let queue;
let handle;

const base = {
  latencyMs: [10, 20],
  timeoutMs: 3000,
  downRate: 0,
  timeoutRate: 0,
  failureRate: 0,
  declineRate: 0,
  processedOnTimeoutRate: 0,
};
const gateway = createGateway({
  name: 'T',
  profile: base,
  rng: () => 0.5,
  sleep: jest.fn().mockResolvedValue(),
});

const types = async (id) => (await getEvents(id)).map((e) => e.type);
const stateOf = async (id) => rebuildPayment(await getEvents(id));

async function waitFor(check, { timeout = 8000, interval = 50 } = {}) {
  const start = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

beforeAll(async () => {
  await connectTestDB();
  await Payment.init();
  await IdempotencyRecord.init();
  await PaymentEvent.init();
  await LedgerTransaction.init();
  await LedgerEntry.init();
  await OutboxMessage.init();
  connection = createRedisConnection();
  queue = createPaymentQueue({ connection, prefix, maxAttempts: 3, backoffDelayMs: 50 });
}, 15000);

beforeEach(async () => {
  await clearDB();
  gateway.reset();
  handle = createPaymentWorker({ connection, prefix, gatewayFor: () => gateway, concurrency: 2 });
});

afterEach(async () => {
  await handle.worker.close();
  await queue.obliterate({ force: true });
  await handle.dlq.obliterate({ force: true });
  await handle.dlq.close();
});

afterAll(async () => {
  await queue.close();
  await connection.quit();
  await closeDB();
});

describe('payment pipeline: API to ledger', () => {
  it('takes a payment from creation through outbox and queue to SUCCESS', async () => {
    const { body } = await createPayment({ merchantId: 'm1', key: 'p-1', body: { amount: 49900 } });

    // Relay ka ek round: outbox se queue mein
    const result = await publishPending({ publish: publishToQueue(queue) });
    expect(result).toEqual({ published: 1, failed: 0 });

    await waitFor(async () => (await stateOf(body.id)).status === 'SUCCESS');
    expect(await types(body.id)).toEqual([
      'PaymentCreated',
      'PaymentProcessingStarted',
      'PaymentSucceeded',
    ]);
    expect((await OutboxMessage.findOne()).status).toBe('PUBLISHED');
    expect(await LedgerTransaction.countDocuments()).toBe(1);
  });

  it('stays safe when the relay crashed after enqueueing and publishes again', async () => {
    const { body } = await createPayment({ merchantId: 'm1', key: 'p-2', body: { amount: 49900 } });

    // Crash ka scenario: job queue mein chala gaya par outbox message PENDING hi raha
    await enqueuePayment(queue, body.id);
    const result = await publishPending({ publish: publishToQueue(queue) });
    expect(result.published).toBe(1);

    await waitFor(async () => (await stateOf(body.id)).status === 'SUCCESS');
    await new Promise((resolve) => setTimeout(resolve, 300)); // koi dusra job chale to dikhe

    expect(await PaymentEvent.countDocuments({ paymentId: body.id })).toBe(3);
    expect(await LedgerTransaction.countDocuments()).toBe(1);
    expect(await LedgerEntry.countDocuments()).toBe(2);
  });
});