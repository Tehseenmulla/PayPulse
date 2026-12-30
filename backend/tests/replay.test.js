const request = require('supertest');
const app = require('../src/app');
const { connectTestDB, clearDB, closeDB } = require('./helpers/db');
const { Payment } = require('../src/modules/payments/payment.model');
const { IdempotencyRecord } = require('../src/modules/idempotency/idempotency.model');
const { PaymentEvent } = require('../src/modules/events/payment-event.model');
const { LedgerTransaction } = require('../src/modules/ledger/ledger-transaction.model');
const { LedgerEntry } = require('../src/modules/ledger/ledger-entry.model');
const { OutboxMessage } = require('../src/modules/outbox/outbox.model');
const { createPayment } = require('../src/modules/payments/payment.service');
const { processPayment } = require('../src/modules/payments/payment.processing');
const { replayPayment, MAX_REPLAYS } = require('../src/modules/payments/payment.replay');
const { getEvents } = require('../src/modules/events/event.service');
const { rebuildPayment } = require('../src/modules/events/projection');
const { createGateway } = require('../src/modules/gateways/gateway.simulator');
const { GatewayError } = require('../src/modules/gateways/gateway-error');
const { enqueuePayment } = require('../src/modules/queue/payment.queue');

jest.setTimeout(20000);

beforeAll(async () => {
  await connectTestDB();
  await Payment.init();
  await IdempotencyRecord.init();
  await PaymentEvent.init();
  await LedgerTransaction.init();
  await LedgerEntry.init();
}, 15000);

beforeEach(clearDB);
afterAll(closeDB);

let keyCounter = 0;
async function newPayment(amount = 49900) {
  const { body } = await createPayment({ merchantId: 'm1', key: `r-${++keyCounter}`, body: { amount } });
  return body.id;
}

const stateOf = async (id) => rebuildPayment(await getEvents(id));
const typesOf = async (id) => (await getEvents(id)).map((e) => e.type);

// Ek sahi chalne wala gateway (replay ke baad payment ko SUCCESS karne ke liye)
const goodGateway = () =>
  createGateway({
    name: 'T',
    profile: {
      latencyMs: [10, 20], timeoutMs: 3000, downRate: 0, timeoutRate: 0,
      failureRate: 0, declineRate: 0, processedOnTimeoutRate: 0,
    },
    rng: () => 0.5,
    sleep: jest.fn().mockResolvedValue(),
  });

// Payment ko ek single attempt mein FAILED karo, diye hue code ke saath
async function failWith(id, code, { retryable = true } = {}) {
  const gateway = {
    name: 'T',
    charge: async () => {
      throw new GatewayError(code, 'boom', { retryable });
    },
  };
  await processPayment({ paymentId: id, attempt: 1, maxAttempts: 1, gateway }).catch(() => {});
  expect((await stateOf(id)).status).toBe('FAILED'); // setup sahi hua ya nahi
}

const replay = (id, merchant = 'm1') => request(app).post(`/payments/${id}/replay`).set('X-Merchant-Id', merchant);

describe('POST /payments/:id/replay', () => {
  it('replays a payment that failed because the gateway was down, and it settles exactly once', async () => {
    const id = await newPayment();
    await failWith(id, 'GATEWAY_DOWN');

    const res = await replay(id);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ paymentId: id, status: 'RETRYING', replay: 1 });

    // PaymentReplayed event DB mein save hua (model ke enum ke saath), aur outbox message bana
    const types = await typesOf(id);
    expect(types[types.length - 1]).toBe('PaymentReplayed');
    expect(await OutboxMessage.countDocuments({ 'payload.paymentId': id, 'payload.replay': 1 })).toBe(1);

    // Worker ka kaam: replay ke baad payment chalao
    const done = await processPayment({ paymentId: id, attempt: 1, maxAttempts: 5, gateway: goodGateway() });
    expect(done.outcome).toBe('SUCCESS');
    const state = await stateOf(id);
    expect(state.status).toBe('SUCCESS');
    expect(state.replayCount).toBe(1);
    expect(await LedgerTransaction.countDocuments({ paymentId: id })).toBe(1);

    // Dobara chalane par bhi settlement ek hi rahe
    const again = await processPayment({ paymentId: id, attempt: 1, maxAttempts: 5, gateway: goodGateway() });
    expect(again.outcome).toBe('ALREADY_FINAL');
    expect(await LedgerTransaction.countDocuments({ paymentId: id })).toBe(1);
  });

  it('refuses a payment that is not FAILED', async () => {
    const created = await newPayment();
    const res = await replay(created);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Only FAILED/);

    const ok = await newPayment();
    await processPayment({ paymentId: ok, gateway: goodGateway() });
    expect((await replay(ok)).status).toBe(409);
  });

  it('refuses a declined payment: retrying cannot fix it', async () => {
    const id = await newPayment();
    await failWith(id, 'GATEWAY_DECLINED', { retryable: false });
    const res = await replay(id);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/DECLINED/);
  });

  it('refuses a payment where a timeout makes the money position uncertain', async () => {
    const id = await newPayment();
    await failWith(id, 'GATEWAY_TIMEOUT');
    const res = await replay(id);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/UNCERTAIN/);
    expect(await OutboxMessage.countDocuments({ 'payload.replay': { $exists: true } })).toBe(0);
  });

  it('lets exactly one of two parallel replays through', async () => {
    const id = await newPayment();
    await failWith(id, 'GATEWAY_DOWN');

    const results = await Promise.allSettled([
      replayPayment({ merchantId: 'm1', paymentId: id }),
      replayPayment({ merchantId: 'm1', paymentId: id }),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(ok).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason.status).toBe(409);
    expect(await OutboxMessage.countDocuments({ 'payload.replay': 1 })).toBe(1);
    expect((await stateOf(id)).replayCount).toBe(1);
  });

  it(`stops after ${MAX_REPLAYS} replays`, async () => {
    const id = await newPayment();
    await failWith(id, 'GATEWAY_DOWN');

    for (let i = 1; i <= MAX_REPLAYS; i += 1) {
      const res = await replay(id);
      expect(res.status).toBe(202);
      expect(res.body.replay).toBe(i);
      await failWith(id, 'GATEWAY_DOWN'); // gateway abhi bhi down: phir FAILED
    }

    const res = await replay(id);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/already replayed/);
  });
});

describe('replay building blocks', () => {
  it('rejects a PaymentReplayed event that does not follow FAILED', () => {
    const events = [
      { paymentId: 'p1', sequence: 1, type: 'PaymentCreated', data: { merchantId: 'm1', amount: 100, currency: 'INR' } },
      { paymentId: 'p1', sequence: 2, type: 'PaymentReplayed', data: {} },
    ];
    expect(() => rebuildPayment(events)).toThrow(/only valid after FAILED/);
  });

  it('gives a replayed payment a new job id, so BullMQ does not silently drop it', async () => {
    const queue = { add: jest.fn().mockResolvedValue({}) };

    await enqueuePayment(queue, 'abc');
    await enqueuePayment(queue, 'abc', { replay: 2 });

    expect(queue.add).toHaveBeenNthCalledWith(1, 'process-payment', { paymentId: 'abc' }, { jobId: 'payment-abc' });
    expect(queue.add).toHaveBeenNthCalledWith(
      2,
      'process-payment',
      { paymentId: 'abc', replay: 2 },
      { jobId: 'payment-abc-replay-2' }
    );
  });
});