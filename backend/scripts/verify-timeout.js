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

const PREFIX = 'paypulse-verify-timeout'; // asli queue se alag
const DB_NAME = 'paypulse_verify'; // asli database se alag

// Gateway A jaisi speed, par saari randomness band. Timeout sirf 500ms ka, taaki script jaldi chale.
const baseProfile = {
  ...PROFILES.A,
  downRate: 0,
  timeoutRate: 0,
  failureRate: 0,
  declineRate: 0,
  timeoutMs: 500,
};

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
  await mongoose.connect(process.env.MONGO_URI.replace('/paypulse?', `/${DB_NAME}?`));
  if (mongoose.connection.name !== DB_NAME) throw new Error('Refusing to run on a non-verify database');
  await mongoose.connection.dropDatabase();
  await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).init()));

  const connection = createRedisConnection();
  const queue = createPaymentQueue({ connection, prefix: PREFIX }); // asli config: 5 attempts
  await queue.obliterate({ force: true });

  // Har payment ka apna gateway: worker is map se uska gateway uthata hai
  const gatewayByPayment = new Map();
  const handle = createPaymentWorker({
    connection,
    prefix: PREFIX,
    gatewayFor: (job) => gatewayByPayment.get(job.data.paymentId),
  });
  await handle.dlq.obliterate({ force: true });

  async function runScenario(label, description, gateway) {
    console.log(`\n=== Scenario ${label}: ${description} ===`);
    const startedAt = Date.now();
    const { body } = await createPayment({
      merchantId: 'verify_merchant',
      key: `scenario-${label}-${Date.now()}`,
      body: { amount: 50000, currency: 'INR' },
    });
    gatewayByPayment.set(body.id, gateway);
    await publishPending({ publish: publishToQueue(queue) });

    await waitFor(async () => {
      const s = rebuildPayment(await getEvents(body.id));
      return s.status === 'SUCCESS' || s.status === 'FAILED';
    }, 60000);
    await new Promise((resolve) => setTimeout(resolve, 500)); // DLQ likhne ka waqt

    const events = await getEvents(body.id);
    const state = rebuildPayment(events);
    const last = events[events.length - 1];
    const ledgerCount = await LedgerTransaction.countDocuments({ paymentId: body.id });
    const dlqCount = (await handle.dlq.getWaiting()).filter((j) => j.data.paymentId === body.id).length;
    const charged = gateway.getRecords().length;

    console.log(`  Time:            ${Math.round((Date.now() - startedAt) / 1000)}s`);
    console.log(
      '  Events:         ',
      events.map((e) => e.type.replace('Payment', '') + (e.data && e.data.code ? `[${e.data.code}]` : '')).join(' > ')
    );
    console.log(`  Status:          ${state.status} (retryCount ${state.retryCount})`);
    console.log('  Last event data:', last.data);
    console.log(`  Gateway charged: ${charged} time(s)`);
    console.log(`  Ledger postings: ${ledgerCount}`);
    console.log(`  DLQ entries:     ${dlqCount}`);
    if (charged > 0 && ledgerCount === 0) {
      console.log('  >>> MISMATCH: gateway charged the money but our ledger has no posting');
    } else if (charged !== ledgerCount) {
      console.log('  >>> MISMATCH between gateway records and ledger');
    } else {
      console.log('  Consistent: gateway and ledger agree');
    }
  }

  // A: pehli attempt timeout par charge ho jata hai, retry par gateway wahi result deta hai
  await runScenario(
    'A',
    'timeout hides a successful charge, retry recovers',
    createGateway({ name: 'A', profile: { ...baseProfile, timeoutRate: 1, processedOnTimeoutRate: 1 } })
  );

  // B: har attempt timeout, kabhi charge nahi hota
  await runScenario(
    'B',
    'every attempt times out, nothing is ever charged',
    createGateway({ name: 'A', profile: { ...baseProfile, timeoutRate: 1, processedOnTimeoutRate: 0 } })
  );

  // C: pehli attempt timeout par charge ho jata hai, phir gateway DOWN ho jata hai
  const real = createGateway({
    name: 'A',
    profile: { ...baseProfile, timeoutRate: 1, processedOnTimeoutRate: 1 },
  });
  let calls = 0;
  const goesDown = {
    name: 'A',
    getRecords: () => real.getRecords(),
    charge: async (payment) => {
      calls += 1;
      if (calls > 1) real.setMode('DOWN');
      return real.charge(payment);
    },
  };
  await runScenario('C', 'timeout hides a charge, then the gateway goes down for good', goesDown);

  await handle.worker.close();
  await queue.obliterate({ force: true });
  await handle.dlq.obliterate({ force: true });
  await handle.dlq.close();
  await queue.close();
  await connection.quit();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  console.log('\nVerification finished and cleaned up.');
})().catch((err) => {
  console.error('VERIFY FAILED:', err.message);
  process.exit(1);
});