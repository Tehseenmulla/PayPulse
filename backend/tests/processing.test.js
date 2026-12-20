const mongoose = require('mongoose');
const { connectTestDB, clearDB, closeDB } = require('./helpers/db');
const { Payment } = require('../src/modules/payments/payment.model');
const { IdempotencyRecord } = require('../src/modules/idempotency/idempotency.model');
const { PaymentEvent } = require('../src/modules/events/payment-event.model');
const { LedgerTransaction } = require('../src/modules/ledger/ledger-transaction.model');
const { LedgerEntry } = require('../src/modules/ledger/ledger-entry.model');
const { createPayment } = require('../src/modules/payments/payment.service');
const { processPayment } = require('../src/modules/payments/payment.processing');
const { getEvents, appendEvent } = require('../src/modules/events/event.service');
const { rebuildPayment } = require('../src/modules/events/projection');
const { createGateway } = require('../src/modules/gateways/gateway.simulator');
const { getAccountBalances, getTrialBalance } = require('../src/modules/ledger/ledger.service');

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

// Base profile mein koi failure nahi. rng hamesha 0.5: rate 0 kabhi trigger nahi, rate 1 hamesha.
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
    key: `k-${++keyCounter}`,
    body: { amount },
  });
  return body.id;
}

const types = async (id) => (await getEvents(id)).map((e) => e.type);
const stateOf = async (id) => rebuildPayment(await getEvents(id));
const lastEvent = async (id) => {
  const events = await getEvents(id);
  return events[events.length - 1];
};

describe('processPayment: success', () => {
  it('moves CREATED to SUCCESS and posts the settlement in the ledger', async () => {
    const id = await newPayment();
    const res = await processPayment({ paymentId: id, gateway: makeGateway() });

    expect(res).toMatchObject({ outcome: 'SUCCESS', gatewayRef: 'T-1' });
    expect(await types(id)).toEqual(['PaymentCreated', 'PaymentProcessingStarted', 'PaymentSucceeded']);
    expect((await stateOf(id)).status).toBe('SUCCESS');
    expect((await Payment.findById(id)).status).toBe('SUCCESS');

    expect(await LedgerTransaction.countDocuments()).toBe(1);
    expect((await getTrialBalance()).balanced).toBe(true);
    expect(await getAccountBalances()).toEqual({ GATEWAY_RECEIVABLE: 49900, MERCHANT_PAYABLE: -49900 });
  });

  it('does nothing when the payment is already final', async () => {
    const id = await newPayment();
    const gateway = makeGateway();
    await processPayment({ paymentId: id, gateway });

    const again = await processPayment({ paymentId: id, gateway });
    expect(again).toMatchObject({ outcome: 'ALREADY_FINAL', status: 'SUCCESS' });
    expect(await PaymentEvent.countDocuments({ paymentId: id })).toBe(3);
    expect(await LedgerTransaction.countDocuments()).toBe(1);
  });

  it('throws for an unknown payment', async () => {
    await expect(
      processPayment({ paymentId: new mongoose.Types.ObjectId(), gateway: makeGateway() })
    ).rejects.toThrow(/not found/);
  });
});

describe('processPayment: retries', () => {
  it('schedules a retry on a retryable failure and posts nothing to the ledger', async () => {
    const id = await newPayment();
    const gateway = makeGateway({ failureRate: 1 });

    await expect(
      processPayment({ paymentId: id, attempt: 1, maxAttempts: 3, gateway })
    ).rejects.toMatchObject({ code: 'GATEWAY_FAILURE', retryable: true });

    const state = await stateOf(id);
    expect(state.status).toBe('RETRYING');
    expect(state.retryCount).toBe(1);
    expect(await types(id)).toEqual(['PaymentCreated', 'PaymentProcessingStarted', 'PaymentRetryScheduled']);
    expect(await LedgerTransaction.countDocuments()).toBe(0);
  });

  it('succeeds on a later attempt after a failure', async () => {
    const id = await newPayment();
    const gateway = makeGateway();

    gateway.setMode('FAIL');
    await expect(
      processPayment({ paymentId: id, attempt: 1, maxAttempts: 3, gateway })
    ).rejects.toMatchObject({ code: 'GATEWAY_FAILURE' });

    gateway.setMode('NORMAL');
    const res = await processPayment({ paymentId: id, attempt: 2, maxAttempts: 3, gateway });

    expect(res.outcome).toBe('SUCCESS');
    expect(await types(id)).toEqual([
      'PaymentCreated',
      'PaymentProcessingStarted',
      'PaymentRetryScheduled',
      'PaymentProcessingStarted',
      'PaymentSucceeded',
    ]);
    const state = await stateOf(id);
    expect(state.status).toBe('SUCCESS');
    expect(state.retryCount).toBe(1);
    expect(await LedgerTransaction.countDocuments()).toBe(1);
  });

  it('marks the payment FAILED and rethrows when the last attempt fails', async () => {
    const id = await newPayment();
    const gateway = makeGateway({ failureRate: 1 });

    await expect(
      processPayment({ paymentId: id, attempt: 3, maxAttempts: 3, gateway })
    ).rejects.toMatchObject({ code: 'GATEWAY_FAILURE' });

    expect((await stateOf(id)).status).toBe('FAILED');
    const last = await lastEvent(id);
    expect(last.type).toBe('PaymentFailed');
    expect(last.data).toMatchObject({ reason: 'GATEWAY_FAILURE', attemptsExhausted: true, uncertain: false });
    expect(await LedgerTransaction.countDocuments()).toBe(0);
  });

  it('fails a declined payment immediately without throwing and without retry', async () => {
    const id = await newPayment();
    const gateway = makeGateway({ declineRate: 1 });

    const res = await processPayment({ paymentId: id, attempt: 1, maxAttempts: 3, gateway });
    expect(res).toMatchObject({ outcome: 'FAILED', reason: 'GATEWAY_DECLINED' });
    expect(await types(id)).toEqual(['PaymentCreated', 'PaymentProcessingStarted', 'PaymentFailed']);
    expect(await LedgerTransaction.countDocuments()).toBe(0);
  });
});

describe('processPayment: timeouts and crashes', () => {
  it('does not double charge when a timeout hid a successful charge', async () => {
    const id = await newPayment();
    const gateway = makeGateway({ timeoutRate: 1, processedOnTimeoutRate: 1 });

    await expect(
      processPayment({ paymentId: id, attempt: 1, maxAttempts: 3, gateway })
    ).rejects.toMatchObject({ code: 'GATEWAY_TIMEOUT' });

    // Gateway ne charge kar diya tha, par hamein pata nahi chala. Retry par wahi result milta hai.
    const res = await processPayment({ paymentId: id, attempt: 2, maxAttempts: 3, gateway });
    expect(res.outcome).toBe('SUCCESS');
    expect(gateway.getRecords()).toHaveLength(1);
    expect(await LedgerTransaction.countDocuments()).toBe(1);
  });

  it('flags the payment as uncertain when the last attempt times out', async () => {
    const id = await newPayment();
    const gateway = makeGateway({ timeoutRate: 1, processedOnTimeoutRate: 0 });

    await expect(
      processPayment({ paymentId: id, attempt: 2, maxAttempts: 2, gateway })
    ).rejects.toMatchObject({ code: 'GATEWAY_TIMEOUT' });

    const last = await lastEvent(id);
    expect(last.type).toBe('PaymentFailed');
    expect(last.data).toMatchObject({ reason: 'GATEWAY_TIMEOUT', uncertain: true });
  });

  it('resumes a payment stuck in PROCESSING without adding a second started event', async () => {
    const id = await newPayment();
    await appendEvent({
      paymentId: id,
      type: 'PaymentProcessingStarted',
      data: { gateway: 'T', attempt: 1 },
      expectedVersion: 1,
    });
    await Payment.updateOne({ _id: id }, { status: 'PROCESSING' });

    const res = await processPayment({ paymentId: id, attempt: 2, gateway: makeGateway() });
    expect(res.outcome).toBe('SUCCESS');
    expect(await types(id)).toEqual(['PaymentCreated', 'PaymentProcessingStarted', 'PaymentSucceeded']);
  });
});

describe('processPayment: concurrency', () => {
  it('never settles the same payment twice when two workers race', async () => {
    const id = await newPayment();
    const gateway = makeGateway();

    const results = await Promise.allSettled([
      processPayment({ paymentId: id, gateway }),
      processPayment({ paymentId: id, gateway }),
    ]);

    // Haarne wala 409 (concurrent change) paata hai, aur kuch nahi
    results
      .filter((r) => r.status === 'rejected')
      .forEach((r) => expect(r.reason.status).toBe(409));

    expect((await stateOf(id)).status).toBe('SUCCESS');
    expect(await PaymentEvent.countDocuments({ paymentId: id, type: 'PaymentSucceeded' })).toBe(1);
    expect(await LedgerTransaction.countDocuments()).toBe(1);
    expect(await LedgerEntry.countDocuments()).toBe(2);
  });
});