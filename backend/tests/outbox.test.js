const { connectTestDB, clearDB, closeDB } = require('./helpers/db');
const { Payment } = require('../src/modules/payments/payment.model');
const { IdempotencyRecord } = require('../src/modules/idempotency/idempotency.model');
const { PaymentEvent } = require('../src/modules/events/payment-event.model');
const { OutboxMessage } = require('../src/modules/outbox/outbox.model');
const { createPayment } = require('../src/modules/payments/payment.service');
const { publishPending } = require('../src/modules/outbox/outbox.service');
const { publishToQueue } = require('../src/modules/outbox/outbox.relay');

beforeAll(async () => {
  await connectTestDB();
  await Payment.init();
  await IdempotencyRecord.init();
  await PaymentEvent.init();
  await OutboxMessage.init();
}, 15000);

beforeEach(clearDB);
afterAll(closeDB);

let keyCounter = 0;
const newPayment = async (amount = 49900) => {
  const { body } = await createPayment({
    merchantId: 'm1',
    key: `o-${++keyCounter}`,
    body: { amount },
  });
  return body;
};

describe('outbox written with the payment', () => {
  it('adds exactly one PENDING PROCESS_PAYMENT message in the same transaction', async () => {
    const payment = await newPayment();
    const messages = await OutboxMessage.find();

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ type: 'PROCESS_PAYMENT', status: 'PENDING', attempts: 0 });
    expect(messages[0].payload.paymentId).toBe(payment.id);
  });

  it('does not add a second message when the request is replayed', async () => {
    await createPayment({ merchantId: 'm1', key: 'same', body: { amount: 49900 } });
    await createPayment({ merchantId: 'm1', key: 'same', body: { amount: 49900 } });
    expect(await OutboxMessage.countDocuments()).toBe(1);
  });

  it('leaves no outbox message behind when the payment transaction fails', async () => {
    const spy = jest.spyOn(PaymentEvent, 'create').mockRejectedValueOnce(new Error('boom'));
    await expect(
      createPayment({ merchantId: 'm1', key: 'k-fail', body: { amount: 49900 } })
    ).rejects.toThrow('boom');
    spy.mockRestore();

    expect(await Payment.countDocuments()).toBe(0);
    expect(await OutboxMessage.countDocuments()).toBe(0);
  });
});

describe('publishPending', () => {
  it('publishes a message once and marks it PUBLISHED', async () => {
    await newPayment();
    const publish = jest.fn().mockResolvedValue();

    expect(await publishPending({ publish })).toEqual({ published: 1, failed: 0 });
    expect(publish).toHaveBeenCalledTimes(1);

    const message = await OutboxMessage.findOne();
    expect(message.status).toBe('PUBLISHED');
    expect(message.publishedAt).toBeTruthy();

    expect(await publishPending({ publish })).toEqual({ published: 0, failed: 0 });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('keeps a message PENDING with a delay when publishing fails, then retries when due', async () => {
    await newPayment();
    const failing = jest.fn().mockRejectedValue(new Error('redis down'));

    expect(await publishPending({ publish: failing })).toEqual({ published: 0, failed: 1 });

    const message = await OutboxMessage.findOne();
    expect(message).toMatchObject({ status: 'PENDING', attempts: 1, lastError: 'redis down' });
    expect(message.availableAt.getTime()).toBeGreaterThan(Date.now());

    // Abhi due nahi, isliye dobara koshish nahi
    const working = jest.fn().mockResolvedValue();
    expect(await publishPending({ publish: working })).toEqual({ published: 0, failed: 0 });
    expect(working).not.toHaveBeenCalled();

    // Due ho gaya: ab publish hona chahiye
    await OutboxMessage.updateOne({ _id: message._id }, { availableAt: new Date(Date.now() - 1000) });
    expect(await publishPending({ publish: working })).toEqual({ published: 1, failed: 0 });
    expect((await OutboxMessage.findOne()).status).toBe('PUBLISHED');
  });

  it('respects the batch size', async () => {
    await newPayment();
    await newPayment();
    await newPayment();
    const publish = jest.fn().mockResolvedValue();

    expect((await publishPending({ publish, batchSize: 2 })).published).toBe(2);
    expect((await publishPending({ publish, batchSize: 2 })).published).toBe(1);
  });

  it('publishes the oldest message first', async () => {
    const first = await newPayment();
    const second = await newPayment();
    const third = await newPayment();
    const order = [];

    await publishPending({
      publish: async (message) => {
        order.push(message.payload.paymentId);
      },
    });
    expect(order).toEqual([first.id, second.id, third.id]);
  });
});

describe('publishToQueue', () => {
  it('rejects an unknown message type', async () => {
    await expect(publishToQueue({})({ type: 'SOMETHING_ELSE', payload: {} })).rejects.toThrow(
      /Unknown outbox message type/
    );
  });
});