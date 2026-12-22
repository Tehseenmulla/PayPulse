
require('dotenv').config();

const app = require('./app');
const { connectDB } = require('./config/db');
const { createRedisConnection } = require('./config/redis');

const { createPaymentQueue } = require('./modules/queue/payment.queue');
const { createPaymentWorker } = require('./modules/queue/payment.worker');
const { startOutboxRelay } = require('./modules/outbox/outbox.relay');

const PORT = process.env.PORT || 4000;

async function start() {
  // 1. Connect MongoDB
  await connectDB();

  // 2. Connect Redis
  const redisConnection = createRedisConnection();
  await redisConnection.ping();
  console.log('Redis connected');

  // 3. Create payment queue
  const queue = createPaymentQueue({
    connection: redisConnection,
  });

  await queue.waitUntilReady();
  console.log('Payment queue ready');

  // 4. Start payment worker
  const paymentWorker = createPaymentWorker({
    connection: redisConnection,
  });

  await paymentWorker.worker.waitUntilReady();
  console.log('Payment worker started');

  // 5. Start Outbox Relay
  const relay = startOutboxRelay({
    queue,
    intervalMs: 500,
  });

  console.log('Outbox relay started');

  // 6. Start Express server
  app.listen(PORT, () => {
    console.log(`PayPulse backend running on port ${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err.message);
  process.exit(1);
});
