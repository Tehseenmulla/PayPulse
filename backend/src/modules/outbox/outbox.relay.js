const { enqueuePayment } = require('../queue/payment.queue');
const { publishPending } = require('./outbox.service');

// Outbox message ko sahi queue job mein badalta hai
function publishToQueue(queue) {
  return async (message) => {
    if (message.type === 'PROCESS_PAYMENT') {
            return enqueuePayment(queue, message.payload.paymentId, { replay: message.payload.replay || 0 });
    }
    throw new Error(`Unknown outbox message type: ${message.type}`);
  };
}

// Har intervalMs par outbox check karta hai. Ek saath do round nahi chalte.
function startOutboxRelay({ queue, intervalMs = 500, batchSize = 50 }) {
  let running = false;
  let stopped = false;

  const tick = async () => {
    if (running || stopped) return;
    running = true;
    try {
      await publishPending({ publish: publishToQueue(queue), batchSize });
    } catch (err) {
      console.error('Outbox relay error:', err.message);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(tick, intervalMs);

  return {
    tick,
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      while (running) await new Promise((resolve) => setTimeout(resolve, 20));
    },
  };
}

module.exports = { startOutboxRelay, publishToQueue };