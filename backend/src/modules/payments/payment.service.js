const { Payment } = require('./payment.model');
const { IdempotencyRecord } = require('../idempotency/idempotency.model');
const { hashRequest } = require('../idempotency/hash');
const { ApiError } = require('../../common/errors');

const KEY_TTL_MS = 24 * 60 * 60 * 1000; // idempotency key 24 ghante yaad rakhi jayegi

function validateBody(body) {
  const { amount, currency = 'INR' } = body || {};
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new ApiError(400, 'amount must be a positive integer (paise)');
  }
  if (typeof currency !== 'string' || currency.length !== 3) {
    throw new ApiError(400, 'currency must be a 3-letter code');
  }
  return { amount, currency: currency.toUpperCase() };
}

function toResponse(p) {
  return {
    id: p._id.toString(),
    merchantId: p.merchantId,
    amount: p.amount,
    currency: p.currency,
    status: p.status,
    createdAt: p.createdAt,
  };
}

// Key pehle se maujood hai: dekhte hain ki ye replay hai, conflict hai ya request abhi chal rahi hai
async function handleExisting({ merchantId, key, requestHash }) {
  const existing = await IdempotencyRecord.findOne({ merchantId, key });
  if (!existing) throw new ApiError(409, 'Please retry the request');
  if (existing.requestHash !== requestHash) {
    throw new ApiError(409, 'Idempotency-Key was already used with a different request payload');
  }
  if (existing.state !== 'COMPLETED') {
    throw new ApiError(409, 'A request with this Idempotency-Key is still in progress');
  }
  return { status: existing.responseStatus, body: existing.responseBody, replayed: true };
}

async function createPayment({ merchantId, key, body }) {
  // Pehle validate: galat request key ko "kha" na jaye
  const { amount, currency } = validateBody(body);
  const requestHash = hashRequest({ amount, currency });

  // Step 1: key claim karo. Unique index ki wajah se parallel requests mein sirf ek jeetegi.
  let record;
  try {
    record = await IdempotencyRecord.create({
      merchantId,
      key,
      requestHash,
      expiresAt: new Date(Date.now() + KEY_TTL_MS),
    });
  } catch (err) {
    if (err.code !== 11000) throw err;
    return handleExisting({ merchantId, key, requestHash });
  }

  // Step 2: payment banao. Fail ho to key wapas chhod do, taaki client retry kar sake.
  let payment;
  try {
    payment = await Payment.create({ merchantId, amount, currency });
  } catch (err) {
    await IdempotencyRecord.deleteOne({ _id: record._id });
    throw err;
  }

  // Step 3: response save karo, taaki replay ho sake
  const responseBody = toResponse(payment);
  await IdempotencyRecord.updateOne(
    { _id: record._id },
    { state: 'COMPLETED', responseStatus: 201, responseBody, paymentId: payment._id }
  );

  return { status: 201, body: responseBody, replayed: false };
}

module.exports = { createPayment };