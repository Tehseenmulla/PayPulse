const request = require('supertest');
const app = require('../src/app');
const { connectTestDB, clearDB, closeDB } = require('./helpers/db');
const { Payment } = require('../src/modules/payments/payment.model');
const { IdempotencyRecord } = require('../src/modules/idempotency/idempotency.model');
const { PaymentEvent } = require('../src/modules/events/payment-event.model');

beforeAll(async () => {
  await connectTestDB();
  await Payment.init();
  await IdempotencyRecord.init();
  await PaymentEvent.init();
}, 15000);

beforeEach(clearDB);
afterAll(closeDB);

// Helper: key null ho to Idempotency-Key header bhejna hi nahi
const post = (key, body = { amount: 49900 }, merchant = 'm1') => {
  let req = request(app).post('/payments').send(body);
  if (merchant) req = req.set('X-Merchant-Id', merchant);
  if (key) req = req.set('Idempotency-Key', key);
  return req;
};

const get = (path, merchant = 'm1') => {
  let req = request(app).get(path);
  if (merchant) req = req.set('X-Merchant-Id', merchant);
  return req;
};

describe('POST /payments', () => {
  it('returns 400 without Idempotency-Key', async () => {
    const res = await post(null);
    expect(res.statusCode).toBe(400);
  });

  it('returns 400 without X-Merchant-Id', async () => {
    const res = await post('k1', { amount: 49900 }, null);
    expect(res.statusCode).toBe(400);
  });

  it('returns 400 for an invalid amount', async () => {
    const res = await post('k1', { amount: 499.5 });
    expect(res.statusCode).toBe(400);
  });

  it('does not consume the key when the request is invalid', async () => {
    await post('k1', { amount: -5 });
    const res = await post('k1', { amount: 49900 });
    expect(res.statusCode).toBe(201);
  });

  it('creates a payment with status CREATED', async () => {
    const res = await post('k1');
    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({ merchantId: 'm1', amount: 49900, currency: 'INR', status: 'CREATED' });
    expect(await Payment.countDocuments()).toBe(1);
  });

  it('stores a PaymentCreated event with sequence 1', async () => {
    const res = await post('k1');
    const events = await PaymentEvent.find({ paymentId: res.body.id });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ sequence: 1, type: 'PaymentCreated' });
    expect(events[0].data).toMatchObject({ merchantId: 'm1', amount: 49900, currency: 'INR' });
  });

  it('replays the original response for the same key and payload', async () => {
    const first = await post('k1');
    const second = await post('k1');
    expect(second.statusCode).toBe(201);
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(second.body.id).toBe(first.body.id);
    expect(await Payment.countDocuments()).toBe(1);
  });

  it('does not add a second event on replay', async () => {
    await post('k1');
    await post('k1');
    expect(await PaymentEvent.countDocuments()).toBe(1);
  });

  it('returns 409 for the same key with a different payload', async () => {
    await post('k1', { amount: 49900 });
    const res = await post('k1', { amount: 99900 });
    expect(res.statusCode).toBe(409);
    expect(await Payment.countDocuments()).toBe(1);
  });

  it('treats the same key from different merchants as independent', async () => {
    await post('k1', { amount: 49900 }, 'm1');
    await post('k1', { amount: 49900 }, 'm2');
    expect(await Payment.countDocuments()).toBe(2);
  });

  it('creates exactly one payment and one event for 20 parallel requests with the same key', async () => {
    const responses = await Promise.all(Array.from({ length: 20 }, () => post('k1')));

    // Har response ya 201 hai (jeeta ya replay) ya 409 ("abhi in progress")
    responses.forEach((r) => expect([201, 409]).toContain(r.statusCode));

    const ids = new Set(responses.filter((r) => r.statusCode === 201).map((r) => r.body.id));
    expect(ids.size).toBe(1);
    expect(await Payment.countDocuments()).toBe(1);
    expect(await PaymentEvent.countDocuments()).toBe(1);
  });

  it('rolls back the payment and releases the key if the event write fails', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const createSpy = jest.spyOn(PaymentEvent, 'create').mockRejectedValueOnce(new Error('boom'));

    const failed = await post('k1');
    expect(failed.statusCode).toBe(500);
    expect(await Payment.countDocuments()).toBe(0);
    expect(await PaymentEvent.countDocuments()).toBe(0);
    expect(await IdempotencyRecord.countDocuments()).toBe(0);

    createSpy.mockRestore();
    errorSpy.mockRestore();

    // Key wapas mil gayi, to retry chal jana chahiye
    const retry = await post('k1');
    expect(retry.statusCode).toBe(201);
    expect(await Payment.countDocuments()).toBe(1);
    expect(await PaymentEvent.countDocuments()).toBe(1);
  });
});

describe('GET /payments/:id', () => {
  it('returns the state rebuilt from events', async () => {
    const created = await post('k1');
    const res = await get(`/payments/${created.body.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      paymentId: created.body.id,
      merchantId: 'm1',
      amount: 49900,
      currency: 'INR',
      status: 'CREATED',
      version: 1,
      retryCount: 0,
    });
  });

  it('returns 404 for another merchant', async () => {
    const created = await post('k1');
    const res = await get(`/payments/${created.body.id}`, 'm2');
    expect(res.statusCode).toBe(404);
  });

  it('returns 404 for an unknown id', async () => {
    const res = await get('/payments/64b7f0c2a1b2c3d4e5f60718');
    expect(res.statusCode).toBe(404);
  });

  it('returns 404 for a malformed id', async () => {
    const res = await get('/payments/not-an-id');
    expect(res.statusCode).toBe(404);
  });

  it('returns 400 without X-Merchant-Id', async () => {
    const created = await post('k1');
    const res = await get(`/payments/${created.body.id}`, null);
    expect(res.statusCode).toBe(400);
  });
});

describe('GET /payments/:id/events', () => {
  it('returns the event history in order', async () => {
    const created = await post('k1');
    const res = await get(`/payments/${created.body.id}/events`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ sequence: 1, type: 'PaymentCreated' });
  });

  it('returns 404 for another merchant', async () => {
    const created = await post('k1');
    const res = await get(`/payments/${created.body.id}/events`, 'm2');
    expect(res.statusCode).toBe(404);
  });
});