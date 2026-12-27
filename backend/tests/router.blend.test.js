const { createRouter } = require('../src/modules/routing/router');
const { CircuitBreaker } = require('../src/modules/circuit-breaker/circuit-breaker');

const okGateway = (name) => ({
  name,
  charge: jest.fn().mockResolvedValue({ status: 'SUCCESS', latencyMs: 100, replayed: false }),
  getRecords: () => [],
});

function build() {
  const gateways = { A: okGateway('A'), B: okGateway('B'), C: okGateway('C') };
  const breakers = {
    A: new CircuitBreaker({ name: 'A' }),
    B: new CircuitBreaker({ name: 'B' }),
    C: new CircuitBreaker({ name: 'C' }),
  };
  return createRouter({ gateways, breakers, rng: () => 0.99 });
}

const feed = (router, name, count, outcome) => {
  for (let i = 0; i < count; i += 1) router.record(name, outcome);
};

describe('router: blending the prior with early results', () => {
  it('drops the score right after the first failure', () => {
    const router = build();
    feed(router, 'A', 1, { success: false, latencyMs: 0 });
    expect(router.scores().A).toBe(0.76);
  });

  it('trusts the observed results more with every new result', () => {
    const router = build();
    feed(router, 'A', 1, { success: true, latencyMs: 100 });
    expect(router.scores().A).toBe(0.916);
    feed(router, 'A', 3, { success: true, latencyMs: 100 });
    expect(router.scores().A).toBe(0.964);
    feed(router, 'A', 1, { success: true, latencyMs: 100 });
    expect(router.scores().A).toBe(0.98); // 5 nateeje: sirf dekhe hue nateeje
  });

  it('scores a gateway with half failures and slow answers far below the prior', () => {
    const router = build();
    feed(router, 'C', 2, { success: true, latencyMs: 1291 });
    feed(router, 'C', 2, { success: false, latencyMs: 1291 });
    expect(router.scores().C).toBe(0.5);
  });

  it('does not prefer a gateway with early failures over an untested one', () => {
    const router = build();
    feed(router, 'A', 2, { success: false, latencyMs: 0 });
    // A kharab dikh raha hai; B aur C untested hain (0.9 each), tie alphabetical
    expect(router.choose().chosen).toBe('B');
  });

  it('ranks the gateways of the dashboard screenshot sensibly', () => {
    const router = build();
    feed(router, 'A', 11, { success: true, latencyMs: 177 });
    feed(router, 'A', 1, { success: false, latencyMs: 177 });
    feed(router, 'B', 7, { success: true, latencyMs: 84 });
    feed(router, 'C', 2, { success: true, latencyMs: 1291 });
    feed(router, 'C', 2, { success: false, latencyMs: 1291 });

    const scores = router.scores();
    expect(scores).toEqual({ A: 0.898, B: 0.983, C: 0.5 });
    expect(scores.C).toBeLessThan(scores.A);
  });
});
