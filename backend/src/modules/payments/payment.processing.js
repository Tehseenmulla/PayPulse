const mongoose = require('mongoose');
const { Payment } = require('./payment.model');
const { getEvents, appendEvent } = require('../events/event.service');
const { rebuildPayment } = require('../events/projection');
const { postSettlement } = require('../ledger/ledger.service');
const { getGateway } = require('../gateways/registry');
const { GatewayError } = require('../gateways/gateway-error');

const FINAL_STATUSES = ['SUCCESS', 'FAILED'];

// Ek event likhna + Payment.status badalna (+ optional extra kaam) ek hi transaction mein
async function commitTransition({ paymentId, type, data, expectedVersion, status, extra }) {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await appendEvent({ paymentId, type, data, expectedVersion, session });
      await Payment.updateOne({ _id: paymentId }, { status }, { session });
      if (extra) await extra(session);
    });
  } finally {
    await session.endSession();
  }
}

// Gateway ki galti ko event mein badalta hai. Retry laayak ho to error dobara throw karta hai.
async function recordGatewayFailure({ paymentId, err, gateway, attempt, maxAttempts, version, sawTimeout }) {
  const info = { gateway: gateway.name, code: err.code, attempt };

  // Decline jaisi galti: retry se kuch nahi badlega, seedha FAILED
  if (!err.retryable) {
    await commitTransition({
      paymentId,
      type: 'PaymentFailed',
      data: { ...info, reason: err.code },
      expectedVersion: version,
      status: 'FAILED',
    });
    return { outcome: 'FAILED', reason: err.code };
  }

  // Abhi koshishein baaki hain: RETRYING, aur queue ko batao ki dobara try kare
  if (attempt < maxAttempts) {
    await commitTransition({
      paymentId,
      type: 'PaymentRetryScheduled',
      data: info,
      expectedVersion: version,
      status: 'RETRYING',
    });
    throw err;
  }

  // Aakhri koshish bhi fail. Agar kisi bhi attempt mein timeout hua tha, to gateway ne paisa kaat liya ho
  // sakta hai (chahe aakhri galti kuch aur thi), isliye uncertain.
  await commitTransition({
    paymentId,
    type: 'PaymentFailed',
    data: {
      ...info,
      reason: err.code,
      attemptsExhausted: true,
      uncertain: err.code === 'GATEWAY_TIMEOUT' || Boolean(sawTimeout),
    },
    expectedVersion: version,
    status: 'FAILED',
  });
  throw err; // queue is job ko DLQ mein daalegi
}

// Payment ki ek processing attempt. Dobara chalane par safe hai (idempotent).
// gateway: ek gateway object, ya function (state) => gateway (router isi tarah gateway chunta hai)
async function processPayment({
  paymentId,
  attempt = 1,
  maxAttempts = 5,
  gateway: gatewayOrSelector = getGateway('A'),
}) {
  const state = rebuildPayment(await getEvents(paymentId));
  if (!state) throw new Error(`Payment ${paymentId} not found`);

  // Queue ne job dobara bheja par kaam ho chuka hai
  if (FINAL_STATUSES.includes(state.status)) {
    return { outcome: 'ALREADY_FINAL', status: state.status };
  }

  // Router payment ki halat (timeoutGateway wagairah) dekhkar gateway chunta hai
  const gateway = typeof gatewayOrSelector === 'function' ? gatewayOrSelector(state) : gatewayOrSelector;

  let version = state.version;

  // CREATED ya RETRYING se PROCESSING. Agar pichhli attempt beech mein crash hui (PROCESSING hi hai), to dobara event nahi.
  if (state.status !== 'PROCESSING') {
    const startedData = { gateway: gateway.name, attempt };
    // Router ka faisla event mein: kyun ye gateway chuna gaya (explainability aur autopsy ke liye)
    if (gateway.decision) {
      startedData.routing = {
        mode: gateway.decision.mode,
        explanation: gateway.decision.explanation,
        scores: gateway.decision.scores,
        skipped: gateway.decision.skipped,
      };
    }
    await commitTransition({
      paymentId,
      type: 'PaymentProcessingStarted',
      data: startedData,
      expectedVersion: version,
      status: 'PROCESSING',
    });
    version += 1;
  }

  // Network call transaction ke bahar. Gateway same paymentId par purana result deta hai, to dobara charge nahi hota.
  let result;
  try {
    result = await gateway.charge({
      paymentId,
      amount: state.amount,
      currency: state.currency,
    });
  } catch (err) {
    if (!(err instanceof GatewayError)) throw err; // koi bug hai, state mat chhedo
    return recordGatewayFailure({
      paymentId,
      err,
      gateway,
      attempt,
      maxAttempts,
      version,
      sawTimeout: state.sawTimeout,
    });
  }

  // Event, status aur ledger settlement ek saath: ya teeno hote hain ya kuch nahi
  await commitTransition({
    paymentId,
    type: 'PaymentSucceeded',
    data: { gateway: gateway.name, gatewayRef: result.gatewayRef, attempt },
    expectedVersion: version,
    status: 'SUCCESS',
    extra: (session) =>
      postSettlement({ paymentId, amount: state.amount, currency: state.currency }, { session }),
  });

  return { outcome: 'SUCCESS', gatewayRef: result.gatewayRef };
}

module.exports = { processPayment, commitTransition };