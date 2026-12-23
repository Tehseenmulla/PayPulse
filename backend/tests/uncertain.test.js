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

const ev = (sequence, type, data = {}) => ({ paymentId: 'p1', sequence, type, data });
const created = ev(1, 'PaymentCreated', { merchantId: 'm1', amount: 49900, currency: 'INR' });

describe('rebuildPayment: sawTimeout', () => {
  it('is false for a new payment', () => {
    expect(rebuildPayment([created]).sawTimeout).toBe(false);
  });

  it('becomes true after a retry that was caused by a timeout', () => {
    const state = rebuildPayment([
      created,
      ev(2, 'PaymentProcessingStarted'),
      ev(3, 'PaymentRetryScheduled', { code: 'GATEWAY_TIMEOUT' }),
      ev(4, 'PaymentProcessingStarted'),
      ev(5, 'PaymentRetryScheduled', { code: 'GATEWAY_DOWN' }),
    ]);
    expect(state.sawTimeout).toBe(true);
  });

  it('stays false when the retries had other causes', () => {
    const state = rebuildPayment([
      created,
      ev(2, 'PaymentProcessingStarted'),
      ev(3, 'PaymentRetryScheduled', { code: 'GATEWAY_FAILURE' }),
      ev(4, 'PaymentProcessingStarted'),
      ev(5, 'PaymentRetryScheduled', { code: 'GATEWAY_DOWN' }),
    ]);
    expect(state.sawTimeout).toBe(false);
  });
});

// Ek gateway jo har call par script ki agli galti throw karta hai
function scriptedGateway(codes) {
  let i = 0;
  return {
    name: 'T',
    charge: async () => {
      const code = codes[i];
      i += 1;
      throw new GatewayError(code, code, { retryable: true });
    },
  };
}

let keyCounter = 0;
async function newPayment() {
  const { body } = await createPayment({
    merchantId: 'm1',
    key: `u-${++keyCounter}`,
    body: { amount: 49900 },
  });
  return body.id;
}

const lastEvent = async (id) => {
  const events = await getEvents(id);
  return events[events.length - 1];
};

describe('processPayment: uncertain payments', () => {
  it('flags the payment uncertain when an earlier attempt timed out, even if the last error was different', async () => {
    const id = await newPayment();
    const gateway = scriptedGateway(['GATEWAY_TIMEOUT', 'GATEWAY_DOWN']);

    await expect(
      processPayment({ paymentId: id, attempt: 1, maxAttempts: 2, gateway })
    ).rejects.toMatchObject({ code: 'GATEWAY_TIMEOUT' });
    await expect(
      processPayment({ paymentId: id, attempt: 2, maxAttempts: 2, gateway })
    ).rejects.toMatchObject({ code: 'GATEWAY_DOWN' });

    const last = await lastEvent(id);
    expect(last.type).toBe('PaymentFailed');
    expect(last.data).toMatchObject({
      reason: 'GATEWAY_DOWN',
      attemptsExhausted: true,
      uncertain: true,
    });
  });

  it('does not flag the payment uncertain when no attempt ever timed out', async () => {
    const id = await newPayment();
    const gateway = scriptedGateway(['GATEWAY_FAILURE', 'GATEWAY_DOWN']);

    await expect(
      processPayment({ paymentId: id, attempt: 1, maxAttempts: 2, gateway })
    ).rejects.toMatchObject({ code: 'GATEWAY_FAILURE' });
    await expect(
      processPayment({ paymentId: id, attempt: 2, maxAttempts: 2, gateway })
    ).rejects.toMatchObject({ code: 'GATEWAY_DOWN' });

    const last = await lastEvent(id);
    expect(last.data).toMatchObject({ reason: 'GATEWAY_DOWN', uncertain: false });
  });
});xt