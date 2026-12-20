const mongoose = require('mongoose');
const { connectTestDB, clearDB, closeDB } = require('./helpers/db');
const { LedgerTransaction } = require('../src/modules/ledger/ledger-transaction.model');
const { LedgerEntry } = require('../src/modules/ledger/ledger-entry.model');
const {
  postTransaction,
  postSettlement,
  reverseTransaction,
  getTrialBalance,
  getAccountBalances,
} = require('../src/modules/ledger/ledger.service');

beforeAll(async () => {
  await connectTestDB();
  await LedgerTransaction.init();
  await LedgerEntry.init();
}, 15000);

beforeEach(clearDB);
afterAll(closeDB);

const newId = () => new mongoose.Types.ObjectId();
const settle = (paymentId, amount = 49900) => postSettlement({ paymentId, amount, currency: 'INR' });

const custom = (entries, paymentId = newId()) =>
  postTransaction({
    postingKey: `test:${paymentId}`,
    paymentId,
    type: 'PAYMENT_SETTLEMENT',
    currency: 'INR',
    entries,
  });

describe('ledger posting', () => {
  it('posts a balanced settlement: 1 transaction, 2 entries, debit equals credit', async () => {
    const paymentId = newId();
    const tx = await settle(paymentId);

    expect(tx.amount).toBe(49900);
    const entries = await LedgerEntry.find({ transactionId: tx._id });
    expect(entries).toHaveLength(2);

    const debit = entries.filter((e) => e.direction === 'DEBIT').reduce((s, e) => s + e.amount, 0);
    const credit = entries.filter((e) => e.direction === 'CREDIT').reduce((s, e) => s + e.amount, 0);
    expect(debit).toBe(49900);
    expect(credit).toBe(49900);
  });

  it('rejects an unbalanced transaction and writes nothing', async () => {
    await expect(
      custom([
        { account: 'GATEWAY_RECEIVABLE', direction: 'DEBIT', amount: 1000 },
        { account: 'MERCHANT_PAYABLE', direction: 'CREDIT', amount: 900 },
      ])
    ).rejects.toThrow(/Unbalanced/);
    expect(await LedgerTransaction.countDocuments()).toBe(0);
    expect(await LedgerEntry.countDocuments()).toBe(0);
  });

  it('rejects a transaction with fewer than two entries', async () => {
    await expect(
      custom([{ account: 'GATEWAY_RECEIVABLE', direction: 'DEBIT', amount: 1000 }])
    ).rejects.toThrow(/at least two/);
  });

  it('rejects zero, negative and non-integer amounts', async () => {
    for (const amount of [0, -100, 10.5]) {
      await expect(
        custom([
          { account: 'GATEWAY_RECEIVABLE', direction: 'DEBIT', amount },
          { account: 'MERCHANT_PAYABLE', direction: 'CREDIT', amount },
        ])
      ).rejects.toThrow(/positive integer/);
    }
  });

  it('rejects an unknown account', async () => {
    await expect(
      custom([
        { account: 'SECRET_ACCOUNT', direction: 'DEBIT', amount: 1000 },
        { account: 'MERCHANT_PAYABLE', direction: 'CREDIT', amount: 1000 },
      ])
    ).rejects.toThrow(/Unknown ledger account/);
  });

  it('rejects a duplicate settlement for the same payment (409)', async () => {
    const paymentId = newId();
    await settle(paymentId);
    await expect(settle(paymentId)).rejects.toMatchObject({ status: 409 });
    expect(await LedgerTransaction.countDocuments()).toBe(1);
    expect(await LedgerEntry.countDocuments()).toBe(2);
  });

  it('lets exactly one of 10 parallel settlements for the same payment succeed', async () => {
    const paymentId = newId();
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => settle(paymentId)));

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.filter((r) => r.status === 'rejected');
    expect(lost.every((r) => r.reason.status === 409)).toBe(true);
    expect(await LedgerTransaction.countDocuments()).toBe(1);
    expect(await LedgerEntry.countDocuments()).toBe(2);
  });

  it('rolls back the transaction if writing entries fails', async () => {
    const spy = jest.spyOn(LedgerEntry, 'create').mockRejectedValueOnce(new Error('boom'));
    await expect(settle(newId())).rejects.toThrow('boom');
    spy.mockRestore();

    expect(await LedgerTransaction.countDocuments()).toBe(0);
    expect(await LedgerEntry.countDocuments()).toBe(0);
  });
});

describe('ledger reversal', () => {
  it('offsets the original so every account nets to zero', async () => {
    const tx = await settle(newId());
    const reversal = await reverseTransaction(tx._id);

    expect(reversal.type).toBe('REVERSAL');
    expect(String(reversal.reversalOf)).toBe(String(tx._id));
    expect(await LedgerTransaction.countDocuments()).toBe(2);
    expect(await LedgerEntry.countDocuments()).toBe(4);
    expect(await getAccountBalances()).toEqual({ GATEWAY_RECEIVABLE: 0, MERCHANT_PAYABLE: 0 });
  });

  it('cannot reverse the same transaction twice (409)', async () => {
    const tx = await settle(newId());
    await reverseTransaction(tx._id);
    await expect(reverseTransaction(tx._id)).rejects.toMatchObject({ status: 409 });
    expect(await LedgerTransaction.countDocuments()).toBe(2);
  });

  it('cannot reverse a reversal (409)', async () => {
    const tx = await settle(newId());
    const reversal = await reverseTransaction(tx._id);
    await expect(reverseTransaction(reversal._id)).rejects.toMatchObject({ status: 409 });
  });

  it('returns 404 when the transaction does not exist', async () => {
    await expect(reverseTransaction(newId())).rejects.toMatchObject({ status: 404 });
  });
});

describe('ledger integrity', () => {
  it('keeps entries and transactions immutable', async () => {
    const tx = await settle(newId());
    const entry = await LedgerEntry.findOne({ transactionId: tx._id });

    await expect(LedgerEntry.updateOne({ _id: entry._id }, { amount: 1 })).rejects.toThrow(/immutable/);
    await expect(LedgerEntry.deleteMany({})).rejects.toThrow(/immutable/);
    await expect(LedgerTransaction.updateOne({ _id: tx._id }, { amount: 1 })).rejects.toThrow(/immutable/);
    await expect(LedgerTransaction.deleteMany({})).rejects.toThrow(/immutable/);

    const doc = await LedgerEntry.findById(entry._id);
    doc.amount = 1;
    await expect(doc.save()).rejects.toThrow(/immutable/);

    expect(await LedgerEntry.countDocuments()).toBe(2);
  });

  it('keeps the trial balance balanced across many payments', async () => {
    await settle(newId(), 49900);
    await settle(newId(), 120000);
    const tx = await settle(newId(), 5000);
    await reverseTransaction(tx._id);

    const trial = await getTrialBalance();
    expect(trial.balanced).toBe(true);
    expect(trial.debit).toBe(49900 + 120000 + 5000 + 5000);

    const balances = await getAccountBalances();
    expect(balances.GATEWAY_RECEIVABLE).toBe(49900 + 120000);
    expect(balances.MERCHANT_PAYABLE).toBe(-(49900 + 120000));
  });
});