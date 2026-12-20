const mongoose = require('mongoose');
const { LedgerTransaction } = require('./ledger-transaction.model');
const { LedgerEntry } = require('./ledger-entry.model');
const { ACCOUNTS, DIRECTIONS } = require('./accounts');
const { ApiError } = require('../../common/errors');

// Entries check karta hai aur total debit return karta hai. Galat ho to database tak jaata hi nahi.
function validateEntries(entries) {
  if (!Array.isArray(entries) || entries.length < 2) {
    throw new Error('A ledger transaction needs at least two entries');
  }
  let debit = 0;
  let credit = 0;
  for (const e of entries) {
    if (!ACCOUNTS.includes(e.account)) throw new Error(`Unknown ledger account: ${e.account}`);
    if (!DIRECTIONS.includes(e.direction)) throw new Error(`Invalid direction: ${e.direction}`);
    if (!Number.isInteger(e.amount) || e.amount <= 0) {
      throw new Error('Entry amount must be a positive integer (paise)');
    }
    if (e.direction === 'DEBIT') debit += e.amount;
    else credit += e.amount;
  }
  if (debit !== credit) throw new Error(`Unbalanced transaction: debit ${debit} != credit ${credit}`);
  return debit;
}

// Transaction aur uski saari entries ek saath likhta hai. session do to caller ki transaction mein judta hai.
async function postTransaction(
  { postingKey, paymentId, type, currency, entries, reversalOf },
  { session } = {}
) {
  const total = validateEntries(entries);

  const write = async (s) => {
    let tx;
    try {
      [tx] = await LedgerTransaction.create(
        [{ postingKey, paymentId, type, currency, amount: total, reversalOf }],
        { session: s }
      );
    } catch (err) {
      if (err.code === 11000) throw new ApiError(409, 'Duplicate ledger posting');
      throw err;
    }
    await LedgerEntry.create(
      entries.map((e) => ({
        transactionId: tx._id,
        paymentId,
        currency,
        account: e.account,
        direction: e.direction,
        amount: e.amount,
      })),
      { session: s, ordered: true }
    );
    return tx;
  };

  if (session) return write(session);

  const own = await mongoose.startSession();
  try {
    let tx;
    await own.withTransaction(async () => {
      tx = await write(own);
    });
    return tx;
  } finally {
    await own.endSession();
  }
}

// Payment settle hone par: gateway se paisa aana hai (debit), merchant ko dena hai (credit)
function postSettlement({ paymentId, amount, currency }, opts) {
  return postTransaction(
    {
      postingKey: `settle:${paymentId}`,
      paymentId,
      type: 'PAYMENT_SETTLEMENT',
      currency,
      entries: [
        { account: 'GATEWAY_RECEIVABLE', direction: 'DEBIT', amount },
        { account: 'MERCHANT_PAYABLE', direction: 'CREDIT', amount },
      ],
    },
    opts
  );
}

// Purani entry edit nahi hoti. Uski ulti entries nayi transaction mein likhte hain.
async function reverseTransaction(transactionId, { session } = {}) {
  const original = await LedgerTransaction.findById(transactionId)
    .session(session || null)
    .lean();
  if (!original) throw new ApiError(404, 'Ledger transaction not found');
  if (original.type === 'REVERSAL') throw new ApiError(409, 'A reversal cannot be reversed');

  const entries = await LedgerEntry.find({ transactionId: original._id })
    .session(session || null)
    .lean();
  const flipped = entries.map((e) => ({
    account: e.account,
    direction: e.direction === 'DEBIT' ? 'CREDIT' : 'DEBIT',
    amount: e.amount,
  }));

  return postTransaction(
    {
      postingKey: `reverse:${original._id}`,
      paymentId: original.paymentId,
      type: 'REVERSAL',
      currency: original.currency,
      entries: flipped,
      reversalOf: original._id,
    },
    { session }
  );
}

// Poore ledger ka total debit aur credit. Dono barabar hone chahiye.
async function getTrialBalance() {
  const rows = await LedgerEntry.aggregate([
    { $group: { _id: '$direction', total: { $sum: '$amount' } } },
  ]);
  const sum = (dir) => (rows.find((r) => r._id === dir) || { total: 0 }).total;
  const debit = sum('DEBIT');
  const credit = sum('CREDIT');
  return { debit, credit, balanced: debit === credit };
}

// Har account ka net balance (debit minus credit)
async function getAccountBalances() {
  const rows = await LedgerEntry.aggregate([
    { $group: { _id: { account: '$account', direction: '$direction' }, total: { $sum: '$amount' } } },
  ]);
  const balances = Object.fromEntries(ACCOUNTS.map((a) => [a, 0]));
  for (const r of rows) {
    balances[r._id.account] += r._id.direction === 'DEBIT' ? r.total : -r.total;
  }
  return balances;
}

module.exports = {
  postTransaction,
  postSettlement,
  reverseTransaction,
  getTrialBalance,
  getAccountBalances,
};