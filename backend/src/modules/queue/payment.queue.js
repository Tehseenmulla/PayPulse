const { Queue } = require('bullmq');
const {
  PAYMENT_QUEUE,
  DEFAULT_PREFIX,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_BACKOFF_MS,
} = require('./queue.config');

function createPaymentQueue({
  connection,
  prefix = DEFAULT_PREFIX,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  backoffDelayMs = DEFAULT_BACKOFF_MS,
}) {
  return new Queue(PAYMENT_QUEUE, {
    connection,
    prefix,
    defaultJobOptions: {
      attempts: maxAttempts,
      backoff: { type: 'exponential', delay: backoffDelayMs },
      removeOnComplete: 1000, // pichhle 1000 poore hue jobs rakho
      removeOnFail: false, // fail hue jobs inspection ke liye rakho
    },
  });
}

// Ek payment ka ek hi job: same jobId dobara add karne par naya job nahi banta
function enqueuePayment(queue, paymentId) {
  return queue.add(
    'process-payment',
    { paymentId: String(paymentId) },
    { jobId: `payment-${paymentId}` }
  );
}

module.exports = { createPaymentQueue, enqueuePayment };