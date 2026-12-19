const { PaymentEvent } = require('./payment-event.model');
const { ApiError } = require('../../common/errors');

// Event ko stream ke end mein jodta hai.
// expectedVersion = abhi tak ka last sequence (bilkul naye payment ke liye 0).
async function appendEvent({ paymentId, type, data = {}, expectedVersion, session }) {
  if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
    throw new Error('expectedVersion must be a non-negative integer');
  }
  try {
    const [event] = await PaymentEvent.create(
      [{ paymentId, sequence: expectedVersion + 1, type, data }],
      session ? { session } : {}
    );
    return event;
  } catch (err) {
    // Unique index ne roka: kisi aur ne pehle hi ye sequence likh diya
    if (err.code === 11000) {
      throw new ApiError(409, 'Payment was modified concurrently, please retry');
    }
    throw err;
  }
}

async function getEvents(paymentId, { session } = {}) {
  const query = PaymentEvent.find({ paymentId }).sort({ sequence: 1 }).lean();
  if (session) query.session(session);
  return query;
}

module.exports = { appendEvent, getEvents };