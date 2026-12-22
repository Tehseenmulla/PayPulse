
const mongoose = require('mongoose');
const { Payment } = require('./payment.model');

const { IdempotencyRecord } = require('../idempotency/idempotency.model');
const { hashRequest } = require('../idempotency/hash');
const { appendEvent, getEvents } = require('../events/event.service');
const { rebuildPayment } = require('../events/projection');
const { addToOutbox } = require('../outbox/outbox.service');
const { ApiError } = require('../../common/errors');

const KEY_TTL_MS = 24 * 60 * 60 * 1000;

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

async function handleExisting({ merchantId, key, requestHash }) {
  const existing = await IdempotencyRecord.findOne({ merchantId, key });

  if (!existing) {
    throw new ApiError(409, 'Please retry the request');
  }

  if (existing.requestHash !== requestHash) {
    throw new ApiError(
      409,
      'Idempotency-Key was already used with a different request payload'
    );
  }

  if (existing.state !== 'COMPLETED') {
    throw new ApiError(
      409,
      'A request with this Idempotency-Key is still in progress'
    );
  }

  return {
    status: existing.responseStatus,
    body: existing.responseBody,
    replayed: true,
  };
}

async function createPayment({ merchantId, key, body }) {
  const { amount, currency } = validateBody(body);
  const requestHash = hashRequest({ amount, currency });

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

  const session = await mongoose.startSession();
  let responseBody;

  try {
    await session.withTransaction(async () => {
      const [payment] = await Payment.create(
        [{ merchantId, amount, currency }],
        { session }
      );

      await appendEvent({
        paymentId: payment._id,
        type: 'PaymentCreated',
        data: { merchantId, amount, currency },
        expectedVersion: 0,
        session,
      });

      await addToOutbox(
        {
          type: 'PROCESS_PAYMENT',
          payload: { paymentId: payment._id.toString() },
        },
        { session }
      );

      responseBody = toResponse(payment);

      await IdempotencyRecord.updateOne(
        { _id: record._id },
        {
          state: 'COMPLETED',
          responseStatus: 201,
          responseBody,
          paymentId: payment._id,
        },
        { session }
      );
    });
  } catch (err) {
    await IdempotencyRecord.deleteOne({ _id: record._id });
    throw err;
  } finally {
    await session.endSession();
  }

  return {
    status: 201,
    body: responseBody,
    replayed: false,
  };
}

async function loadEvents(merchantId, paymentId) {
  if (!mongoose.isValidObjectId(paymentId)) {
    throw new ApiError(404, 'Payment not found');
  }

  const events = await getEvents(paymentId);

  if (!events.length || events[0].data.merchantId !== merchantId) {
    throw new ApiError(404, 'Payment not found');
  }

  return events;
}

async function getPayment({ merchantId, paymentId }) {
  const events = await loadEvents(merchantId, paymentId);
  return rebuildPayment(events);
}

async function getPaymentEvents({ merchantId, paymentId }) {
  const events = await loadEvents(merchantId, paymentId);

  return events.map((e) => ({
    sequence: e.sequence,
    type: e.type,
    data: e.data,
    createdAt: e.createdAt,
  }));
}

module.exports = {
  createPayment,
  getPayment,
  getPaymentEvents,
};