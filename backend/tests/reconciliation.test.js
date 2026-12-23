const mongoose = require('mongoose');
const { connectTestDB, clearDB, closeDB } = require('./helpers/db');
const { Payment } = require('../src/modules/payments/payment.model');
const { IdempotencyRecord } = require('../src/modules/idempotency/idempotency.model');
const { PaymentEvent } = require('../src/modules/events/payment-event.model');
const { LedgerTransaction } = require('../src/modules/ledger/ledger-transaction.model');
const { LedgerEntry } = require('../src/modules/ledger/ledger-entry.model');
const { OutboxMessage } = require('../src/modules/outbox/outbox.model');
const { createPayment } = require('../src/modules/payments/payment.service');
const { processPayment } = require('../src/modules/payments/payment.processing');
const { postSettlement } = require('../src/modules/ledger/ledger.service');
const { reconcile } = require('../src/modules/reconciliation/reconciliation.service');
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

const recordsOf = (gateway) => gateway.getRecords().map((r) => ({ ...r, gateway: gateway.name }));

let keyCounter = 0;
async function newPayment(amount = 49900) {
  const { body } = await createPayment({
    merchantId: 'm1',
    key: `r-${++keyCounter}`,
    body: { amount },
  });
  return body.id;
}

// Payment ko SUCCESS tak le jao. Gateway ke records saath mein deta hai.
async function successfulPayment() {
  const gateway = makeGateway();
  const id = await newPayment();
  await processPayment({ paymentId: id, gateway });
  return { id, gateway };
}

// Payment ko decline karwake FAILED banao (gateway ne kuch charge nahi kiya)
async function declinedPayment() {
  const id = await newPayment();
  await processPayment({ paymentId: id, gateway: makeGateway({ declineRate: 1 }) });
  return id;
}

const fakeGatewayRecord = (paymentId, overrides = {}) => ({
  paymentId: String(paymentId),
  gatewayRef: 'X-1',
  gateway: 'X',
  amount: 49900,
  currency: 'INR',
  status: 'SUCCESS',
  ...overrides,
});

describe('reconcile: healthy data', () => {
  it('reports nothing when payment, ledger and gateway agree', async () => {
    const { gateway } = await successfulPayment();
    const report = await reconcile({ gatewayRecords: recordsOf(gateway) });
    expect(report.checked).toBe(1);
    expect(report.mismatches).toEqual([]);
  });

  it('ignores a payment that is still in flight', async () => {
    await newPayment();
    const report = await reconcile({ gatewayRecords: [] });
    expect(report.mismatches).toEqual([]);
  });
});

describe('reconcile: SUCCESS payments', () => {
  it('finds a SUCCESS payment whose ledger posting is missing and marks it safe to repair', async () => {
    const { gateway } = await successfulPayment();
    // Corruption ka nakli scenario: ledger ka data seedha database se hata do
    await LedgerEntry.collection.deleteMany({});
    await LedgerTransaction.collection.deleteMany({});

    const report = await reconcile({ gatewayRecords: recordsOf(gateway) });
    expect(report.mismatches).toHaveLength(1);
    expect(report.mismatches[0].type).toBe('SUCCESS_WITHOUT_LEDGER');
    expect(report.mismatches[0].suggestedAction).toMatch(/^SAFE_TO_REPAIR/);
  });

  it('finds a SUCCESS payment that the gateway never charged', async () => {
    await successfulPayment();
    const report = await reconcile({ gatewayRecords: [] });
    expect(report.mismatches).toHaveLength(1);
    expect(report.mismatches[0].type).toBe('SUCCESS_WITHOUT_GATEWAY_RECORD');
  });

  it('finds an amount that disagrees between payment and gateway', async () => {
    const { id } = await successfulPayment();
    const report = await reconcile({ gatewayRecords: [fakeGatewayRecord(id, { amount: 100 })] });
    expect(report.mismatches).toHaveLength(1);
    expect(report.mismatches[0]).toMatchObject({
      type: 'AMOUNT_MISMATCH',
      details: { source: 'gateway', expected: { amount: 49900 }, actual: { amount: 100 } },
    });
  });
});

describe('reconcile: FAILED payments', () => {
  it('finds a FAILED payment that the gateway actually charged', async () => {
    const id = await declinedPayment();
    const report = await reconcile({ gatewayRecords: [fakeGatewayRecord(id)] });
    expect(report.mismatches).toHaveLength(1);
    expect(report.mismatches[0]).toMatchObject({
      type: 'GATEWAY_CHARGED_NOT_SUCCESS',
      details: { gatewayRef: 'X-1', uncertain: false },
    });
  });

  it('shows the uncertain flag when a timeout hid the charge', async () => {
    const id = await newPayment();
    let i = 0;
    const codes = ['GATEWAY_TIMEOUT', 'GATEWAY_DOWN'];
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

    const report = await reconcile({ gatewayRecords: [fakeGatewayRecord(id)] });
    expect(report.mismatches).toHaveLength(1);
    expect(report.mismatches[0]).toMatchObject({
      type: 'GATEWAY_CHARGED_NOT_SUCCESS',
      details: { uncertain: true },
    });
  });

  it('finds a ledger posting for a FAILED payment', async () => {
    const id = await declinedPayment();
    await postSettlement({ paymentId: id, amount: 49900, currency: 'INR' });

    const report = await reconcile({ gatewayRecords: [] });
    expect(report.mismatches).toHaveLength(1);
    expect(report.mismatches[0].type).toBe('LEDGER_FOR_UNSUCCESSFUL_PAYMENT');
  });
});

describe('reconcile: orphans, stuck and broken payments', () => {
  it('finds a ledger posting with no payment', async () => {
    await postSettlement({ paymentId: new mongoose.Types.ObjectId(), amount: 1000, currency: 'INR' });
    const report = await reconcile({ gatewayRecords: [] });
    expect(report.checked).toBe(0);
    expect(report.mismatches).toHaveLength(1);
    expect(report.mismatches[0].type).toBe('ORPHAN_LEDGER_POSTING');
  });

  it('finds a gateway record with no payment', async () => {
    const report = await reconcile({
      gatewayRecords: [fakeGatewayRecord(new mongoose.Types.ObjectId())],
    });
    expect(report.mismatches).toHaveLength(1);
    expect(report.mismatches[0].type).toBe('ORPHAN_GATEWAY_RECORD');
  });

  it('flags a payment that has not progressed for too long', async () => {
    await newPayment();
    const later = () => Date.now() + 11 * 60 * 1000; // 11 minute baad
    const report = await reconcile({ gatewayRecords: [], now: later });
    expect(report.mismatches).toHaveLength(1);
    expect(report.mismatches[0]).toMatchObject({ type: 'STUCK_PAYMENT', severity: 'medium' });
  });

  it('flags a payment record that has no events', async () => {
    await Payment.create({ merchantId: 'm1', amount: 100 });
    const report = await reconcile({ gatewayRecords: [] });
    expect(report.mismatches).toHaveLength(1);
    expect(report.mismatches[0].type).toBe('PAYMENT_WITHOUT_EVENTS');
  });
});