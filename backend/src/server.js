require('dotenv').config();
const mongoose = require('mongoose');
const app = require('./app');
const { connectDB } = require('./config/db');
const { createRedisConnection } = require('./config/redis');
const { createPaymentQueue } = require('./modules/queue/payment.queue');
const { createPaymentWorker } = require('./modules/queue/payment.worker');
const { startOutboxRelay } = require('./modules/outbox/outbox.relay');
const { listGateways } = require('./modules/gateways/registry');
const { getBreaker } = require('./modules/circuit-breaker/registry');
const { getRouter } = require('./modules/routing/registry');

const PORT = process.env.PORT || 4000;

async function start() {
  await connectDB();

  // Circuit ki state badalne par log, taaki dikhe ki kab khula aur kab band hua
  for (const gateway of listGateways()) {
    getBreaker(gateway.name, {
      onStateChange: ({ name, from, to }) => console.log(`Circuit ${name}: ${from} -> ${to}`),
    });
  }
  const router = getRouter();

  const connection = createRedisConnection();
  const queue = createPaymentQueue({ connection });
  const workerHandle = createPaymentWorker({ connection, gatewayFor: () => router.gatewayFor });
  const relay = startOutboxRelay({ queue });

  const server = app.listen(PORT, () => console.log(`PayPulse backend running on port ${PORT}`));

  // Band hote waqt: naye kaam rokho, chal rahe kaam khatam hone do, phir connections band
  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, shutting down...`);
    server.close();
    await relay.stop();
    await workerHandle.close();
    await queue.close();
    await connection.quit();
    await mongoose.disconnect();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

start().catch((err) => {
  console.error('Failed to start server:', err.message);
  process.exit(1);
});
