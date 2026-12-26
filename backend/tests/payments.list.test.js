const request = require('supertest');
const app = require('../src/app');
const { connectTestDB, clearDB, closeDB } = require('./helpers/db');
const { Payment } = require('../src/modules/payments/payment.model');
const { IdempotencyRecord } = require('../src/modules/idempotency/idempotency.model');
const { PaymentEvent } = require('../src/modules/events/payment-event.model');
const { OutboxMessage } = require('../src/modules/outbox/outbox.model');
const { createPayment } = require('../src/modules/payments/payment.service');

beforeAll(async () => {
  await connectTestDB();
  await Payment.init();
  await IdempotencyRecord.init();
  await PaymentEvent.init();
  await OutboxMessage.init();
}, 15000);

beforeEach(clearDB);
afterAll(closeDB);

const make = async (merchantId, key, amount = 49900) =>
  (await createPayment({ merchantId, key, body: { amount } })).body.id;

const list = (merchant, query = '') => {
  let req = request(app).get(`/payments${query}`);
  if (merchant) req = req.set('X-Merchant-Id', merchant);
  return req;
};

describe('GET /payments', () => {
  it('returns 400 without X-Merchant-Id', async () => {
    const res = await list(null);
    expect(res.statusCode).toBe(400);
  });

  it('lists the newest payments first with their status', async () => {
    const a = await make('m1', 'l-1');
    const b = await make('m1', 'l-2');
    const c = await make('m1', 'l-3');

    const res = await list('m1');
    expect(res.statusCode).toBe(200);
    expect(res.body.map((p) => p.id)).toEqual([c, b, a]);
    expect(res.body[0]).toMatchObject({ amount: 49900, currency: 'INR', status: 'CREATED' });
  });

  it('lists only the payments of the calling merchant', async () => {
    await make('m1', 'l-1');
    await make('m1', 'l-2');
    await make('m2', 'l-3');

    expect((await list('m1')).body).toHaveLength(2);
    expect((await list('m2')).body).toHaveLength(1);
  });

  it('respects the limit parameter and ignores a bad one', async () => {
    await make('m1', 'l-1');
    await make('m1', 'l-2');
    await make('m1', 'l-3');

    expect((await list('m1', '?limit=2')).body).toHaveLength(2);
    expect((await list('m1', '?limit=abc')).body).toHaveLength(3);
  });
});