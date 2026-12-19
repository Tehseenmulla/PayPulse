const mongoose = require('mongoose');
const { connectTestDB, clearDB, closeDB } = require('./helpers/db');
const { PaymentEvent } = require('../src/modules/events/payment-event.model');
const { appendEvent, getEvents } = require('../src/modules/events/event.service');
const { rebuildPayment } = require('../src/modules/events/projection');

beforeAll(async () => {
  await connectTestDB();
  await PaymentEvent.init(); // unique index pehle ban jaye
}, 15000);

beforeEach(clearDB);
afterAll(closeDB);

const newId = () => new mongoose.Types.ObjectId();
const createdData = { merchantId: 'm1', amount: 49900, currency: 'INR' };

describe('event store', () => {
  it('appends events with increasing sequence and returns them in order', async () => {
    const paymentId = newId();
    await appendEvent({ paymentId, type: 'PaymentCreated', data: createdData, expectedVersion: 0 });
    await appendEvent({ paymentId, type: 'PaymentProcessingStarted', expectedVersion: 1 });
    await appendEvent({ paymentId, type: 'PaymentSucceeded', expectedVersion: 2 });

    const events = await getEvents(paymentId);
    expect(events.map((e) => e.sequence)).toEqual([1, 2, 3]);
    expect(events.map((e) => e.type)).toEqual([
      'PaymentCreated',
      'PaymentProcessingStarted',
      'PaymentSucceeded',
    ]);
  });

  it('rebuilds the payment state from stored events', async () => {
    const paymentId = newId();
    await appendEvent({ paymentId, type: 'PaymentCreated', data: createdData, expectedVersion: 0 });
    await appendEvent({ paymentId, type: 'PaymentProcessingStarted', expectedVersion: 1 });
    await appendEvent({ paymentId, type: 'PaymentSucceeded', expectedVersion: 2 });

    const state = rebuildPayment(await getEvents(paymentId));
    expect(state).toMatchObject({ status: 'SUCCESS', version: 3, amount: 49900 });
  });

  it('rejects an append with a stale expectedVersion (409)', async () => {
    const paymentId = newId();
    await appendEvent({ paymentId, type: 'PaymentCreated', data: createdData, expectedVersion: 0 });
    await appendEvent({ paymentId, type: 'PaymentProcessingStarted', expectedVersion: 1 });

    await expect(
      appendEvent({ paymentId, type: 'PaymentFailed', expectedVersion: 1 })
    ).rejects.toMatchObject({ status: 409 });
  });

  it('keeps independent sequences for different payments', async () => {
    const a = newId();
    const b = newId();
    await appendEvent({ paymentId: a, type: 'PaymentCreated', data: createdData, expectedVersion: 0 });
    await appendEvent({ paymentId: b, type: 'PaymentCreated', data: createdData, expectedVersion: 0 });

    expect((await getEvents(a))[0].sequence).toBe(1);
    expect((await getEvents(b))[0].sequence).toBe(1);
  });

  it('lets exactly one of 10 parallel appends with the same expectedVersion win', async () => {
    const paymentId = newId();
    await appendEvent({ paymentId, type: 'PaymentCreated', data: createdData, expectedVersion: 0 });

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        appendEvent({ paymentId, type: 'PaymentProcessingStarted', expectedVersion: 1 })
      )
    );

    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost.every((r) => r.reason.status === 409)).toBe(true);
    expect(await PaymentEvent.countDocuments({ paymentId })).toBe(2);
  });

  it('makes events immutable (update, delete and save are blocked)', async () => {
    const paymentId = newId();
    const event = await appendEvent({
      paymentId,
      type: 'PaymentCreated',
      data: createdData,
      expectedVersion: 0,
    });

    await expect(
      PaymentEvent.updateOne({ _id: event._id }, { type: 'PaymentFailed' })
    ).rejects.toThrow(/immutable/);
    await expect(PaymentEvent.deleteMany({ paymentId })).rejects.toThrow(/immutable/);

    const doc = await PaymentEvent.findById(event._id);
    doc.data = { hacked: true };
    await expect(doc.save()).rejects.toThrow(/immutable/);

    expect(await PaymentEvent.countDocuments({ paymentId })).toBe(1);
  });

  it('rejects an invalid expectedVersion', async () => {
    await expect(
      appendEvent({ paymentId: newId(), type: 'PaymentCreated', expectedVersion: -1 })
    ).rejects.toThrow();
    await expect(
      appendEvent({ paymentId: newId(), type: 'PaymentCreated', expectedVersion: 1.5 })
    ).rejects.toThrow();
  });

  it('rejects an unknown event type', async () => {
    await expect(
      appendEvent({ paymentId: newId(), type: 'PaymentTeleported', expectedVersion: 0 })
    ).rejects.toThrow();
  });
});