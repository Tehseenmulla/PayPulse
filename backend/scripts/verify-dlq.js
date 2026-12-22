require('dotenv').config();
const mongoose = require('mongoose');
const { createRedisConnection } = require('../src/config/redis');
const { createPaymentQueue } = require('../src/modules/queue/payment.queue');
const { createPaymentWorker } = require('../src/modules/queue/payment.worker');
const { createPayment } = require('../src/modules/payments/payment.service');
const { publishPending } = require('../src/modules/outbox/outbox.service');
const { publishToQueue } = require('../src/modules/outbox/outbox.relay');
const { getEvents } = require('../src/modules/events/event.service');
const { rebuildPayment } = require('../src/modules/events/projection');
const { createGateway } = require('../src/modules/gateways/gateway.simulator');
const { PROFILES } = require('../src/modules/gateways/registry');
const { LedgerTransaction } = require('../src/modules/ledger/ledger-transaction.model');

const PREFIX = 'paypulse-verify'; // asli queue se alag
const DB_NAME = 'paypulse_verify'; // asli database se alag

async function waitFor(check, timeoutMs, intervalMs = 200) {
  const start = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

(async () => {
  // Alag database: shuru mein saaf karke naya banate hain
  await mongoose.connect(process.env.MONGO_URI.replace('/paypulse?', `/${DB_NAME}?`));
  if (mongoose.connection.name !== DB_NAME) throw new Error('Refusing to run on a non-verify database');
  await mongoose.connection.dropDatabase();
  await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).init()));

  const connection = createRedisConnection();
  // Asli application ki config: koi override nahi (5 attempts, 1000ms exponential backoff)
  const queue = createPaymentQueue({ connection, prefix: PREFIX });
  await queue.obliterate({ force: true });

  // Gateway A jaisi speed, par hamesha GATEWAY_FAILURE (random down, timeout, decline band)
  const failingGateway = createGateway({
    name: 'A',
    profile: { ...PROFILES.A, downRate: 0, timeoutRate: 0, declineRate: 0, failureRate: 1 },
  });
  const handle = createPaymentWorker({ connection, prefix: PREFIX, gatewayFor: () => failingGateway });
  await handle.dlq.obliterate({ force: true });

  const startedAt = Date.now();
  const { body } = await createPayment({
    merchantId: 'verify_merchant',
    key: `verify-${Date.now()}`,
    body: { amount: 50000, currency: 'INR' },
  });
  console.log('Payment created:', body.id);
  console.log('Outbox publish:', await publishPending({ publish: publishToQueue(queue) }));

  // 5 attempts ka backoff: 1s + 2s + 4s + 8s = 15s, upar se gateway ki latency. 60s tak ruko.
  console.log('Waiting for all 5 attempts (about 16 seconds)...');
  await waitFor(async () => {
    const state = rebuildPayment(await getEvents(body.id));
    return state.status === 'FAILED';
  }, 60000);
  const elapsed = Math.round((Date.now() - startedAt) / 1000);

  const events = await getEvents(body.id);
  const t0 = new Date(events[0].createdAt).getTime();
  console.log(`\nPayment reached FAILED after ${elapsed}s. Event history:`);
  events.forEach((e) => {
    const detail = e.data && e.data.attempt ? ` (attempt ${e.data.attempt})` : '';
    console.log(`  #${String(e.sequence).padStart(2)} +${String(new Date(e.createdAt).getTime() - t0).padStart(5)}ms  ${e.type}${detail}`);
  });

  const state = rebuildPayment(events);
  console.log('\nFinal state:', { status: state.status, retryCount: state.retryCount, version: state.version });
  console.log('Last event data:', events[events.length - 1].data);

  const job = await queue.getJob(`payment-${body.id}`);
  console.log('\nQueue job:', {
    attemptsMade: job.attemptsMade,
    attempts: job.opts.attempts,
    backoff: job.opts.backoff,
    failedReason: job.failedReason,
  });

  const dead = await waitFor(async () => {
    const jobs = await handle.dlq.getWaiting();
    return jobs.length ? jobs : null;
  }, 10000);
  console.log('\nDLQ entries:', dead.length);
  console.log('DLQ payload:', dead[0].data);

  console.log('\nLedger transactions for this payment:', await LedgerTransaction.countDocuments());

  // Safai: verify database aur verify queue hata do
  await handle.worker.close();
  await queue.obliterate({ force: true });
  await handle.dlq.obliterate({ force: true });
  await handle.dlq.close();
  await queue.close();
  await connection.quit();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  console.log('\nVerification finished and cleaned up.');
})().catch(async (err) => {
  console.error('VERIFY FAILED:', err.message);
  process.exit(1);
});