const { createRouter } = require('../src/modules/routing/router');
const { CircuitBreaker } = require('../src/modules/circuit-breaker/circuit-breaker');
const { GatewayError } = require('../src/modules/gateways/gateway-error');

// Nakli ghadi, taaki breaker ka waqt test khud chalaye
let t;
const makeBreaker = (name) =>
  new CircuitBreaker({ name, failureThreshold: 1, openDurationMs: 1000, now: () => t });

const okGateway = (name, latencyMs = 100) => ({
  name,
  charge: jest.fn().mockResolvedValue({ status: 'SUCCESS', latencyMs, replayed: false }),
  getRecords: () => [],
});

const failingGateway = (name, code) => ({
  name,
  charge: jest.fn().mockRejectedValue(new GatewayError(code, code, { retryable: true })),
  getRecords: () => [],
});

function build({ gateways = {}, options = {} } = {}) {
  const all = { A: okGateway('A'), B: okGateway('B'), C: okGateway('C'), ...gateways };
  const breakers = { A: makeBreaker('A'), B: makeBreaker('B'), C: makeBreaker('C') };
  const router = createRouter({ gateways: all, breakers, rng: () => 0.99, ...options });
  return { router, gateways: all, breakers };
}

const openBreaker = (breaker) =>
  breaker
    .execute(() => Promise.reject(new GatewayError('GATEWAY_DOWN', 'down', { retryable: true })))
    .catch(() => {});

const feed = (router, name, count, outcome) => {
  for (let i = 0; i < count; i += 1) router.record(name, outcome);
};

const pay = { paymentId: 'p1', amount: 49900, currency: 'INR' };

beforeEach(() => {
  t = 0;
});

describe('router scoring', () => {
  it('uses the prior score until a gateway has enough samples', () => {
    const { router } = build();
    expect(router.scores()).toEqual({ A: 0.9, B: 0.9, C: 0.9 });
  });

  it('scores success rate and speed once there are enough samples', () => {
    const { router } = build();
    feed(router, 'A', 10, { success: true, latencyMs: 100 });
    expect(router.scores().A).toBe(0.98);
  });

  it('lowers the score when calls fail', () => {
    const { router } = build();
    feed(router, 'A', 5, { success: true, latencyMs: 0 });
    feed(router, 'A', 5, { success: false, latencyMs: 0 });
    expect(router.scores().A).toBe(0.6);
  });

  it('only remembers the most recent outcomes', () => {
    const { router } = build({ options: { windowSize: 5 } });
    feed(router, 'A', 5, { success: false, latencyMs: 0 });
    feed(router, 'A', 5, { success: true, latencyMs: 0 });
    expect(router.scores().A).toBe(1);
  });

  it('penalises a slow gateway', () => {
    const { router } = build();
    feed(router, 'A', 10, { success: true, latencyMs: 1000 });
    feed(router, 'B', 10, { success: true, latencyMs: 100 });
    expect(router.scores().A).toBe(0.8);
    expect(router.scores().B).toBe(0.98);
  });
});

describe('router choosing', () => {
  it('exploits the best-scoring gateway and explains why', () => {
    const { router } = build();
    feed(router, 'B', 10, { success: true, latencyMs: 100 });
    const decision = router.choose();
    expect(decision).toMatchObject({ chosen: 'B', mode: 'EXPLOIT' });
    expect(decision.explanation).toContain('B');
  });

  it('breaks ties alphabetically', () => {
    const { router } = build();
    expect(router.choose().chosen).toBe('A');
  });

  it('explores another gateway when the random number is below epsilon', () => {
    const randoms = [0.01, 0];
    const { router } = build({ options: { rng: () => randoms.shift() } });
    feed(router, 'B', 10, { success: true, latencyMs: 100 });

    const decision = router.choose();
    expect(decision.mode).toBe('EXPLORE');
    expect(decision.chosen).toBe('A'); // B sabse achha hai, baaki mein A pehle
  });

  it('never explores when only one gateway is available', async () => {
    const { router, breakers } = build({ options: { rng: () => 0 } });
    await openBreaker(breakers.B);
    await openBreaker(breakers.C);

    const decision = router.choose();
    expect(decision).toMatchObject({ chosen: 'A', mode: 'ONLY_CHOICE' });
  });

  it('skips a gateway whose circuit is open and says why', async () => {
    const { router, breakers } = build();
    await openBreaker(breakers.A);

    const decision = router.choose();
    expect(decision.chosen).not.toBe('A');
    expect(decision.skipped).toEqual([{ gateway: 'A', reason: 'CIRCUIT_OPEN' }]);
  });

  it('still returns a gateway when every circuit is open', async () => {
    const { router, breakers } = build();
    feed(router, 'C', 10, { success: true, latencyMs: 100 });
    await openBreaker(breakers.A);
    await openBreaker(breakers.B);
    await openBreaker(breakers.C);

    const decision = router.choose();
    expect(decision).toMatchObject({ chosen: 'C', mode: 'ALL_UNAVAILABLE' });
  });

  it('pins the retry to the gateway that timed out, even if it scores worse or its circuit is open', async () => {
    const { router, breakers } = build();
    feed(router, 'A', 10, { success: true, latencyMs: 100 });
    await openBreaker(breakers.C);

    const decision = router.choose({ pinned: 'C' });
    expect(decision).toMatchObject({ chosen: 'C', mode: 'PINNED' });
  });

  it('moves traffic away from a gateway that keeps failing', () => {
    const { router } = build();
    feed(router, 'A', 10, { success: false, latencyMs: 0 });
    expect(router.choose().chosen).not.toBe('A');
  });

  it('keeps only the newest decisions in the log', () => {
    const { router } = build({ options: { maxDecisions: 3 } });
    for (let i = 0; i < 5; i += 1) router.choose();
    const log = router.getDecisions();
    expect(log).toHaveLength(3);
  });
});

describe('router gatewayFor', () => {
  it('returns a gateway named after the decision', () => {
    const { router } = build();
    const gateway = router.gatewayFor(null);
    expect(gateway.name).toBe(gateway.decision.chosen);
  });

  it('records a successful charge with its latency', async () => {
    const { router } = build();
    await router.gatewayFor(null).charge(pay);
    expect(router.stats().A).toMatchObject({ samples: 1, successRate: 1, avgLatencyMs: 100 });
  });

  it('records a technical error as a failure', async () => {
    const { router } = build({ gateways: { A: failingGateway('A', 'GATEWAY_FAILURE') } });
    await expect(router.gatewayFor(null).charge(pay)).rejects.toMatchObject({ code: 'GATEWAY_FAILURE' });
    expect(router.stats().A).toMatchObject({ samples: 1, successRate: 0 });
  });

  it('counts a decline as a healthy response', async () => {
    const { router } = build({ gateways: { A: failingGateway('A', 'GATEWAY_DECLINED') } });
    await expect(router.gatewayFor(null).charge(pay)).rejects.toMatchObject({ code: 'GATEWAY_DECLINED' });
    expect(router.stats().A).toMatchObject({ samples: 1, successRate: 1 });
  });

  it('does not learn anything from a rejection by an open circuit', async () => {
    const { router, breakers } = build();
    await openBreaker(breakers.A);

    await expect(router.gatewayFor({ timeoutGateway: 'A' }).charge(pay)).rejects.toMatchObject({
      code: 'CIRCUIT_OPEN',
    });
    expect(router.stats().A.samples).toBe(0);
  });
});

describe('CircuitBreaker.isAvailable', () => {
  it('is true while CLOSED', () => {
    expect(makeBreaker('A').isAvailable()).toBe(true);
  });

  it('is false while OPEN and true once the wait is over, without changing the state', async () => {
    const breaker = makeBreaker('A');
    await openBreaker(breaker);
    expect(breaker.isAvailable()).toBe(false);

    t = 1000;
    expect(breaker.isAvailable()).toBe(true);
    expect(breaker.snapshot().state).toBe('OPEN');
  });

  it('is false in HALF_OPEN while a test request is in flight', async () => {
    const breaker = makeBreaker('A');
    await openBreaker(breaker);
    t = 1000;

    let finish;
    const probe = breaker.execute(() => new Promise((resolve) => { finish = () => resolve('ok'); }));
    expect(breaker.isAvailable()).toBe(false);

    finish();
    await probe;
    expect(breaker.isAvailable()).toBe(true);
  });
});