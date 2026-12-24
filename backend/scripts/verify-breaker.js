const { createGateway } = require('../src/modules/gateways/gateway.simulator');
const { PROFILES } = require('../src/modules/gateways/registry');
const { CircuitBreaker } = require('../src/modules/circuit-breaker/circuit-breaker');
const { withCircuitBreaker } = require('../src/modules/circuit-breaker/protected-gateway');

const quiet = { ...PROFILES.A, downRate: 0, timeoutRate: 0, failureRate: 0, declineRate: 0, latencyMs: [5, 10] };
const gateway = createGateway({ name: 'A', profile: quiet });

// Asli gateway kitni baar chhua gaya, wo ginte hain
let realCalls = 0;
const originalCharge = gateway.charge;
gateway.charge = async (payment) => {
  realCalls += 1;
  return originalCharge(payment);
};

const breaker = new CircuitBreaker({
  name: 'A',
  failureThreshold: 3,
  openDurationMs: 1000,
  onStateChange: ({ from, to }) => console.log(`      >>> circuit ${from} -> ${to}`),
});
const protectedGateway = withCircuitBreaker(gateway, breaker);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let n = 0;

async function call() {
  n += 1;
  const before = realCalls;
  let result;
  try {
    await protectedGateway.charge({ paymentId: `demo-${n}`, amount: 50000, currency: 'INR' });
    result = 'SUCCESS';
  } catch (err) {
    result = err.code;
  }
  const hit = realCalls > before ? 'yes' : 'NO ';
  console.log(`call ${n}: ${result.padEnd(16)} touched the gateway: ${hit}  state: ${breaker.snapshot().state}`);
}

(async () => {
  console.log('--- Part 1: gateway starts failing (threshold 3, open for 1 second) ---');
  gateway.setMode('FAIL');
  for (let i = 0; i < 5; i += 1) await call();

  console.log('\n--- Gateway recovers; waiting 1.1 seconds for the circuit to try again ---');
  gateway.setMode('NORMAL');
  await sleep(1100);
  await call(); // test request
  await call();

  console.log('\n--- Part 2: gateway fails again, and the test request fails too ---');
  gateway.setMode('FAIL');
  for (let i = 0; i < 3; i += 1) await call();
  await sleep(1100);
  await call(); // test request fail hogi
  await call(); // turant: OPEN

  console.log(`\nTotal calls made: ${n}, calls that actually reached the gateway: ${realCalls}`);
})();