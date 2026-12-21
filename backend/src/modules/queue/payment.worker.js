const { Worker, Queue } = require('bullmq');
const { processPayment } = require('../payments/payment.processing');
const { PAYMENT_QUEUE, DLQ_QUEUE, DEFAULT_PREFIX } = require('./queue.config');

// Saari koshishein fail hone par job ki ek copy DLQ mein, taaki insaan dekh sake
async function moveToDlq(dlq, paymentId, err, attempts) {
  try {
    await dlq.add(
      'dead-payment',
      {
        paymentId,
        reason: err.message,
        code: err.code || null,
        attempts,
        failedAt: new Date().toISOString(),
      },
      { jobId: `dead-${paymentId}` }
    );
  } catch (dlqErr) {
    // DLQ ki galti asli error ko dabaye nahi
    console.error('Failed to write to DLQ:', dlqErr.message);
  }
}

// gatewayFor(job) optional hai: abhi default gateway, baad mein router yahan aayega
function createPaymentWorker({
  connection,
  prefix = DEFAULT_PREFIX,
  gatewayFor,
  concurrency = 5,
}) {
  const dlq = new Queue(DLQ_QUEUE, { connection, prefix });

  const worker = new Worker(
    PAYMENT_QUEUE,
    async (job) => {
      const { paymentId } = job.data;
      // attemptsMade: pehle kitni koshishein ho chuki hain (pehli baar 0)
      const attempt = job.attemptsMade + 1;
      const maxAttempts = job.opts.attempts || 1;

      try {
        return await processPayment({
          paymentId,
          attempt,
          maxAttempts,
          gateway: gatewayFor ? gatewayFor(job) : undefined,
        });
      } catch (err) {
        if (attempt >= maxAttempts) await moveToDlq(dlq, paymentId, err, attempt);
        throw err; // job fail maana jaaye, taaki BullMQ retry ya final fail sambhale
      }
    },
    { connection, prefix, concurrency }
  );

  worker.on('error', (err) => console.error('Payment worker error:', err.message));

  return {
    worker,
    dlq,
    close: async () => {
      await worker.close();
      await dlq.close();
    },
  };
}

module.exports = { createPaymentWorker };