const { getEvents } = require('../events/event.service');
const { rebuildPayment } = require('../events/projection');
const { getAutopsy } = require('../autopsy/autopsy.service');
const { addToOutbox } = require('../outbox/outbox.service');
const { commitTransition } = require('./payment.processing');
const { ApiError } = require('../../common/errors');

const MAX_REPLAYS = 3;
// Sirf wo failures jahan gateway ki galti thi aur paisa nahi kata
const REPLAYABLE_CATEGORIES = ['GATEWAY_UNAVAILABLE', 'GATEWAY_ERRORS'];

async function replayPayment({ merchantId, paymentId }) {
  // Autopsy: payment mil jaye, merchant sahi ho, aur "paisa safe hai ya nahi" ka wahi logic
  const autopsy = await getAutopsy({ merchantId, paymentId });
  const state = rebuildPayment(await getEvents(paymentId));

  if (state.status !== 'FAILED') {
    throw new ApiError(409, `Only FAILED payments can be replayed (status is ${state.status})`);
  }
  if (autopsy.money.status !== 'SAFE_NOT_CHARGED') {
    throw new ApiError(409, `Replay refused: money status is ${autopsy.money.status}, not SAFE_NOT_CHARGED`);
  }
  if (!REPLAYABLE_CATEGORIES.includes(autopsy.cause.category)) {
    throw new ApiError(409, `Replay refused: a ${autopsy.cause.category} failure cannot be fixed by retrying`);
  }
  if (state.replayCount >= MAX_REPLAYS) {
    throw new ApiError(409, `Replay refused: already replayed ${MAX_REPLAYS} times`);
  }

  const replay = state.replayCount + 1;

  // Event + status + outbox message: ya teeno honge ya kuch nahi.
  // expectedVersion ki wajah se do parallel replay mein ek 409 paayega.
  await commitTransition({
    paymentId,
    type: 'PaymentReplayed',
    data: { replay, previousReason: state.failureReason, requestedBy: merchantId },
    expectedVersion: state.version,
    status: 'RETRYING',
    extra: (session) =>
      addToOutbox({ type: 'PROCESS_PAYMENT', payload: { paymentId: String(paymentId), replay } }, { session }),
  });

  return { paymentId: String(paymentId), status: 'RETRYING', replay };
}

module.exports = { replayPayment, MAX_REPLAYS };