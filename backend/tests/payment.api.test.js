const request = require('supertest');
const app = require('../src/app');
const { connectTestDB, clearDB, closeDB } = require('./helpers/db');
const { Payment } = require('../src/modules/payments/payment.model');
const { IdempotencyRecord } = require('../src/modules/idempotency/idempotency.model');

beforeAll(async () => {
  await connectTestDB();
  await Payment.init();
  await IdempotencyRecord.init();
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

  it('replays the original response for the same key and payload', async () => {
    const first = await post('k1');
    const second = await post('k1');
    expect(second.statusCode).toBe(201);
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(second.body.id).toBe(first.body.id);
    expect(await Payment.countDocuments()).toBe(1);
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

  it('creates exactly one payment for 20 parallel requests with the same key', async () => {
    const responses = await Promise.all(Array.from({ length: 20 }, () => post('k1')));

    // Har response ya 201 hai (jeeta ya replay) ya 409 ("abhi in progress")
    responses.forEach((r) => expect([201, 409]).toContain(r.statusCode));

    const ids = new Set(responses.filter((r) => r.statusCode === 201).map((r) => r.body.id));
    expect(ids.size).toBe(1);
    expect(await Payment.countDocuments()).toBe(1);
  });
});