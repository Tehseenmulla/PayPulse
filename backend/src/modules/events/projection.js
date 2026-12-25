const { assertTransition } = require('../payments/payment.stateMachine');

// Kaunsa event payment ko kis status par le jaata hai
const EVENT_TO_STATUS = {
  PaymentProcessingStarted: 'PROCESSING',
  PaymentRetryScheduled: 'RETRYING',
  PaymentSucceeded: 'SUCCESS',
  PaymentFailed: 'FAILED',
};

// Events ko ek ek karke chalake payment ki current state banata hai.
// Stream kharab ho (gap, galat transition, unknown event) to error deta hai.
function rebuildPayment(events) {
  if (!events.length) return null;

  const first = events[0];
  if (first.type !== 'PaymentCreated' || first.sequence !== 1) {
    throw new Error('Event stream must start with PaymentCreated at sequence 1');
  }

  const state = {
    paymentId: String(first.paymentId),
    merchantId: first.data.merchantId,
    amount: first.data.amount,
    currency: first.data.currency,
    status: 'CREATED',
    retryCount: 0,
    failureReason: null,
    // Kabhi gateway timeout hua? Timeout par gateway ne paisa kaat liya ho sakta hai.
    sawTimeout: false,
    // Aakhri timeout kis gateway par hua: retry usi par jaani chahiye, warna double charge ka khatra
    timeoutGateway: null,
    version: first.sequence,
  };

  for (const event of events.slice(1)) {
    if (event.sequence !== state.version + 1) {
      throw new Error(`Gap in event stream at sequence ${event.sequence}`);
    }
    const nextStatus = EVENT_TO_STATUS[event.type];
    if (!nextStatus) throw new Error(`Unknown event type: ${event.type}`);

    assertTransition(state.status, nextStatus);
    state.status = nextStatus;
    state.version = event.sequence;

    if (event.type === 'PaymentRetryScheduled') {
      state.retryCount += 1;
      if ((event.data || {}).code === 'GATEWAY_TIMEOUT') {
        state.sawTimeout = true;
        state.timeoutGateway = (event.data || {}).gateway || null;
      }
    }
    if (event.type === 'PaymentFailed') state.failureReason = (event.data || {}).reason || null;
  }

  return state;
}

module.exports = { rebuildPayment, EVENT_TO_STATUS };