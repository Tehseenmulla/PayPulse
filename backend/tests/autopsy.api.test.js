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
const { createGateway } = require('../src/modules/gateways/gateway.simulator');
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

beforeEach(clearDB);
afterAll(closeDB);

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
async function newPayment() {
  const { body } = await createPayment({
    merchantId: 'm1',
    key: `au-${++keyCounter}`,
    body: { amount: 49900 },
  });
  return body.id;
}

const autopsy = (id, merchant = 'm1') => {
  let req = request(app).get(`/payments/${id}/autopsy`);
  if (merchant) req = req.set('X-Merchant-Id', merchant);
  return req;
};

describe('GET /payments/:id/autopsy', () => {
  it('returns 400 without X-Merchant-Id', async () => {
    const id = await newPayment();
    const res = await autopsy(id, null);
    expect(res.statusCode).toBe(400);
  });

  it('returns 404 for an unknown or malformed id', async () => {
    expect((await autopsy('64b7f0c2a1b2c3d4e5f60718')).statusCode).toBe(404);
    expect((await autopsy('not-an-id')).statusCode).toBe(404);
  });

  it('returns 404 for another merchant', async () => {
    const id = await newPayment();
    expect((await autopsy(id, 'm2')).statusCode).toBe(404);
  });

  it('explains a successful payment as settled', async () => {
    const id = await newPayment();
    await processPayment({ paymentId: id, gateway: makeGateway() });

    const res = await autopsy(id);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      status: 'SUCCESS',
      cause: { category: 'SUCCEEDED' },
      money: { status: 'SETTLED' },
    });
    expect(res.body.timeline).toHaveLength(3);
  });

  it('explains a declined payment and says the customer was not charged', async () => {
    const id = await newPayment();
    await processPayment({ paymentId: id, gateway: makeGateway({ declineRate: 1 }) });

    const res = await autopsy(id);
    expect(res.body).toMatchObject({
      status: 'FAILED',
      cause: { category: 'DECLINED' },
      money: { status: 'SAFE_NOT_CHARGED' },
    });
  });

  it('explains a payment that ended uncertain after a timeout', async () => {
    const id = await newPayment();
    const codes = ['GATEWAY_TIMEOUT', 'GATEWAY_DOWN'];
    let i = 0;
    const gateway = {
      name: 'T',
      charge: async () => {
        const code = codes[i];
        i += 1;
        throw new GatewayError(code, code, { retryable: true });
      },
    };
    await expect(processPayment({ paymentId: id, attempt: 1, maxAttempts: 2, gateway })).rejects.toThrow();
    await expect(processPayment({ paymentId: id, attempt: 2, maxAttempts: 2, gateway })).rejects.toThrow();

    const res = await autopsy(id);
    expect(res.body).toMatchObject({
      status: 'FAILED',
      cause: { category: 'UNCERTAIN_TIMEOUT' },
      money: { status: 'UNCERTAIN' },
    });
    expect(res.body.findings.map((f) => f.code)).toContain('RETRIED_AFTER_TIMEOUT');
  });
});