require('dotenv').config();
const mongoose = require('mongoose');
const { createPayment } = require('../src/modules/payments/payment.service');
const { processPayment } = require('../src/modules/payments/payment.processing');
const { reconcile } = require('../src/modules/reconciliation/reconciliation.service');
const { createGateway } = require('../src/modules/gateways/gateway.simulator');
const { PROFILES } = require('../src/modules/gateways/registry');
const { LedgerTransaction } = require('../src/modules/ledger/ledger-transaction.model');
const { LedgerEntry } = require('../src/modules/ledger/ledger-entry.model');

const DB_NAME = 'paypulse_verify'; // asli database se alag

const quiet = { ...PROFILES.A, downRate: 0, timeoutRate: 0, failureRate: 0, declineRate: 0, latencyMs: [5, 10] };

async function newPayment(label) {
  const { body } = await createPayment({
    merchantId: 'verify_merchant',
    key: `${label}-${Date.now()}`,
    body: { amount: 50000, currency: 'INR' },
  });
  return body.id;
}

(async () => {
  await mongoose.connect(process.env.MONGO_URI.replace('/paypulse?', `/${DB_NAME}?`));
  if (mongoose.connection.name !== DB_NAME) throw new Error('Refusing to run on a non-verify database');
  await mongoose.connection.dropDatabase();
  await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).init()));

  const healthy = createGateway({ name: 'A', profile: quiet });

  // 1: sab theek
  const p1 = await newPayment('ok');
  await processPayment({ paymentId: p1, gateway: healthy });

  // 2: timeout par charge ho gaya, phir gateway down (scenario C)
  const timedOut = createGateway({
    name: 'A',
    profile: { ...quiet, timeoutRate: 1, processedOnTimeoutRate: 1, timeoutMs: 50 },
  });
  let calls = 0;
  const goesDown = {
    name: 'A',
    getRecords: () => timedOut.getRecords(),
    charge: async (payment) => {
      calls += 1;
      if (calls > 1) timedOut.setMode('DOWN');
      return timedOut.charge(payment);
    },
  };
  const p2 = await newPayment('uncertain');
  for (const attempt of [1, 2]) {
    try {
      await processPayment({ paymentId: p2, attempt, maxAttempts: 2, gateway: goesDown });
    } catch (err) {
      // retry laayak galti: queue hoti to dobara chalati
    }
  }

  // 3: payment SUCCESS, par ledger ka data kho gaya (nakli corruption)
  const p3 = await newPayment('lostledger');
  await processPayment({ paymentId: p3, gateway: healthy });
  const p3Id = new mongoose.Types.ObjectId(p3);
  await LedgerEntry.collection.deleteMany({ paymentId: p3Id });
  await LedgerTransaction.collection.deleteMany({ paymentId: p3Id });

  const gatewayRecords = [...healthy.getRecords(), ...timedOut.getRecords()].map((r) => ({
    ...r,
    gateway: 'A',
  }));

  console.log('Payments created:');
  console.log('  1 (healthy)        ', p1);
  console.log('  2 (timeout + down) ', p2);
  console.log('  3 (ledger lost)    ', p3);

  const report = await reconcile({ gatewayRecords });
  console.log('\nPayments checked:', report.checked);
  console.log('Mismatches by type:', report.byType);
  report.mismatches.forEach((m) => {
    console.log(`\n[${m.severity}] ${m.type}  payment ${m.paymentId}`);
    console.log('  details:', JSON.stringify(m.details));
    console.log('  action: ', m.suggestedAction);
  });

  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  console.log('\nVerification finished and cleaned up.');
})().catch((err) => {
  console.error('VERIFY FAILED:', err.message);
  process.exit(1);
});