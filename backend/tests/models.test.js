const { connectTestDB, clearDB, closeDB } = require('./helpers/db');
const { Payment } = require('../src/modules/payments/payment.model');
const { IdempotencyRecord } = require('../src/modules/idempotency/idempotency.model');

beforeAll(async () => {
  await connectTestDB();
  // Indexes pehle ban jayein, tabhi unique constraint test ho sakta hai
  await Payment.init();
  await IdempotencyRecord.init();
}, 15000);

beforeEach(clearDB);
afterAll(closeDB);

const inOneDay = () => new Date(Date.now() + 24 * 60 * 60 * 1000);
const record = (overrides = {}) => ({
  merchantId: 'm1',
  key: 'key-1',
  requestHash: 'hash-1',
  expiresAt: inOneDay(),
  ...overrides,
});

describe('Payment model', () => {
  it('saves a valid payment with default status CREATED', async () => {
    const p = await Payment.create({ merchantId: 'm1', amount: 49900 });
    expect(p.status).toBe('CREATED');
    expect(p.currency).toBe('INR');
  });

  it('rejects a non-integer amount', async () => {
    await expect(Payment.create({ merchantId: 'm1', amount: 499.5 })).rejects.toThrow();
  });

  it('rejects zero and negative amounts', async () => {
    await expect(Payment.create({ merchantId: 'm1', amount: 0 })).rejects.toThrow();
    await expect(Payment.create({ merchantId: 'm1', amount: -100 })).rejects.toThrow();
  });
});

describe('IdempotencyRecord unique index', () => {
  it('rejects the same key for the same merchant', async () => {
    await IdempotencyRecord.create(record());
    await expect(IdempotencyRecord.create(record())).rejects.toMatchObject({ code: 11000 });
  });

  it('allows the same key for a different merchant', async () => {
    await IdempotencyRecord.create(record());
    await expect(IdempotencyRecord.create(record({ merchantId: 'm2' }))).resolves.toBeTruthy();
  });

  it('allows a different key for the same merchant', async () => {
    await IdempotencyRecord.create(record());
    await expect(IdempotencyRecord.create(record({ key: 'key-2' }))).resolves.toBeTruthy();
  });

  it('lets exactly one of 20 parallel inserts with the same key succeed', async () => {
    const attempts = Array.from({ length: 20 }, () => IdempotencyRecord.create(record()));
    const results = await Promise.allSettled(attempts);
    const succeeded = results.filter((r) => r.status === 'fulfilled').length;
    expect(succeeded).toBe(1);
    expect(await IdempotencyRecord.countDocuments()).toBe(1);
  });
});