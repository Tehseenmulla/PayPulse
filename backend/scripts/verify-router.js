const { createGateway } = require('../src/modules/gateways/gateway.simulator');
const { CircuitBreaker } = require('../src/modules/circuit-breaker/circuit-breaker');
const { createRouter } = require('../src/modules/routing/router');

const instant = async () => {}; // demo jaldi chale, isliye asli intezaar nahi
const quiet = { timeoutMs: 3000, downRate: 0, timeoutRate: 0, declineRate: 0, processedOnTimeoutRate: 0 };

function buildGateways() {
  return {
    A: createGateway({ name: 'A', profile: { ...quiet, latencyMs: [100, 300], failureRate: 0.5 }, sleep: instant }),
    B: createGateway({ name: 'B', profile: { ...quiet, latencyMs: [50, 150], failureRate: 0.02 }, sleep: instant }),
    C: createGateway({ name: 'C', profile: { ...quiet, latencyMs: [400, 900], failureRate: 0.05 }, sleep: instant }),
  };
}

function buildRouter(gateways, breakerOptions) {
  const breakers = {};
  for (const name of Object.keys(gateways)) breakers[name] = new CircuitBreaker({ name, ...breakerOptions });
  return createRouter({ gateways, breakers });
}

let counter = 0;
async function pay(router, state = null) {
  counter += 1;
  const gateway = router.gatewayFor(state);
  try {
    await gateway.charge({ paymentId: `demo-${counter}`, amount: 50000, currency: 'INR' });
    return { gateway, code: 'SUCCESS' };
  } catch (err) {
    return { gateway, code: err.code };
  }
}

(async () => {
  // Part 1: router seekhta hai (breaker lagbhag band, taaki sirf seekhna dikhe)
  console.log('=== Part 1: 400 payments, A fails half the time, B is reliable, C is slow ===');
  const router1 = buildRouter(buildGateways(), { failureThreshold: 100000 });
  const picked = { A: 0, B: 0, C: 0 };
  const modes = { EXPLOIT: 0, EXPLORE: 0, ONLY_CHOICE: 0 };
  for (let i = 0; i < 400; i += 1) {
    const { gateway } = await pay(router1);
    picked[gateway.name] += 1;
    modes[gateway.decision.mode] = (modes[gateway.decision.mode] || 0) + 1;
  }
  const stats = router1.stats();
  for (const name of ['A', 'B', 'C']) {
    const s = stats[name];
    console.log(
      `  ${name}: got ${String(picked[name]).padStart(3)} of 400 payments (${Math.round((picked[name] / 4))}%), ` +
        `success ${Math.round(s.successRate * 100)}%, avg latency ${s.avgLatencyMs}ms, score ${s.score}`
    );
  }
  console.log('  Decisions:', modes);
  console.log('  Last decision:', router1.getDecisions().slice(-1)[0].explanation);

  // Part 2: A bilkul down. Breaker khulta hai aur router A ko chhod deta hai
  console.log('\n=== Part 2: gateway A goes down, circuit breaker opens after 3 failures ===');
  const gateways2 = buildGateways();
  gateways2.A.setMode('DOWN');
  const router2 = buildRouter(gateways2, { failureThreshold: 3, openDurationMs: 60000 });
  for (let i = 1; i <= 8; i += 1) {
    const { gateway, code } = await pay(router2);
    const skipped = gateway.decision.skipped.map((s) => `${s.gateway}:${s.reason}`).join(',') || 'none';
    console.log(`  payment ${i}: sent to ${gateway.name}, result ${code.padEnd(16)} skipped: ${skipped}`);
  }

  // Part 3: timeout ke baad retry usi gateway par
  console.log('\n=== Part 3: a timeout happened on C, so the retry is pinned to C ===');
  const router3 = buildRouter(buildGateways(), { failureThreshold: 100000 });
  const pinned = router3.gatewayFor({ timeoutGateway: 'C' });
  console.log(`  ${pinned.decision.explanation}`);
})();