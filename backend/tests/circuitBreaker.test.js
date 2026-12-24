const { CircuitBreaker } = require('../src/modules/circuit-breaker/circuit-breaker');
const { withCircuitBreaker } = require('../src/modules/circuit-breaker/protected-gateway');
const { getBreaker, breakerSnapshots, resetBreakers } = require('../src/modules/circuit-breaker/registry');
const { GatewayError } = require('../src/modules/gateways/gateway-error');
const { createGateway } = require('../src/modules/gateways/gateway.simulator');

// Nakli ghadi: test khud waqt aage badhata hai
let t;
const make = (overrides = {}) =>
  new CircuitBreaker({ name: 'T', failureThreshold: 3, openDurationMs: 1000, now: () => t, ...overrides });

const ok = () => Promise.resolve('ok');
const fail = () => Promise.reject(new GatewayError('GATEWAY_FAILURE', 'x', { retryable: true }));
const swallow = (promise) => promise.catch(() => {});

async function trip(breaker) {
  for (let i = 0; i < 3; i += 1) await swallow(breaker.execute(fail));
}

beforeEach(() => {
  t = 0;
  resetBreakers();
});

describe('CircuitBreaker', () => {
  it('starts CLOSED and passes calls through', async () => {
    const breaker = make();
    expect(breaker.snapshot().state).toBe('CLOSED');
    await expect(breaker.execute(ok)).resolves.toBe('ok');
  });

  it('opens after the threshold of consecutive failures', async () => {
    const breaker = make();
    await swallow(breaker.execute(fail));
    await swallow(breaker.execute(fail));
    expect(breaker.snapshot().state).toBe('CLOSED');
    await swallow(breaker.execute(fail));
    expect(breaker.snapshot().state).toBe('OPEN');
  });

  it('resets the failure count after a success', async () => {
    const breaker = make();
    await swallow(breaker.execute(fail));
    await swallow(breaker.execute(fail));
    await breaker.execute(ok);
    await swallow(breaker.execute(fail));
    await swallow(breaker.execute(fail));
    expect(breaker.snapshot().state).toBe('CLOSED');
  });

  it('rejects instantly without calling the function while OPEN', async () => {
    const breaker = make();
    await trip(breaker);
    const fn = jest.fn().mockResolvedValue('ok');

    await expect(breaker.execute(fn)).rejects.toMatchObject({ code: 'CIRCUIT_OPEN', retryable: true });
    expect(fn).not.toHaveBeenCalled();
  });

  it('stays OPEN until the open duration has passed', async () => {
    const breaker = make();
    await trip(breaker);
    t = 999;
    await expect(breaker.execute(ok)).rejects.toMatchObject({ code: 'CIRCUIT_OPEN' });
  });

  it('allows exactly one probe request in HALF_OPEN', async () => {
    const breaker = make();
    await trip(breaker);
    t = 1000;

    let finishProbe;
    const slowProbe = () => new Promise((resolve) => { finishProbe = () => resolve('probe-ok'); });

    const probe = breaker.execute(slowProbe); // test request jaa chuki hai
    expect(breaker.snapshot().state).toBe('HALF_OPEN');
    await expect(breaker.execute(ok)).rejects.toMatchObject({ code: 'CIRCUIT_OPEN' }); // doosri nahi jayegi

    finishProbe();
    await expect(probe).resolves.toBe('probe-ok');
    expect(breaker.snapshot().state).toBe('CLOSED');
  });

  it('closes after a successful probe and starts counting failures from zero', async () => {
    const breaker = make();
    await trip(breaker);
    t = 1000;
    await breaker.execute(ok);

    await swallow(breaker.execute(fail));
    await swallow(breaker.execute(fail));
    expect(breaker.snapshot().state).toBe('CLOSED'); // threshold 3 hai, abhi 2 hi hue
  });

  it('reopens and restarts the wait when the probe fails', async () => {
    const breaker = make();
    await trip(breaker);
    t = 1000;
    await swallow(breaker.execute(fail)); // test request fail
    expect(breaker.snapshot().state).toBe('OPEN');

    t = 1500;
    await expect(breaker.execute(ok)).rejects.toMatchObject({ code: 'CIRCUIT_OPEN' });
    t = 2000;
    await expect(breaker.execute(ok)).resolves.toBe('ok'); // naya intezaar poora hua
  });

  it('reports every state change', async () => {
    const changes = [];
    const breaker = make({ onStateChange: ({ from, to }) => changes.push(`${from}>${to}`) });
    await trip(breaker);
    t = 1000;
    await breaker.execute(ok);
    expect(changes).toEqual(['CLOSED>OPEN', 'OPEN>HALF_OPEN', 'HALF_OPEN>CLOSED']);
  });

  it('ignores errors that say nothing about the gateway health', async () => {
    const breaker = make();
    const bug = () => Promise.reject(new TypeError('bug'));
    for (let i = 0; i < 5; i += 1) {
      await swallow(breaker.execute(bug, { classify: () => 'ignore' }));
    }
    expect(breaker.snapshot().state).toBe('CLOSED');
  });

  it('frees the probe slot when the probe fails with an ignored error', async () => {
    const breaker = make();
    await trip(breaker);
    t = 1000;
    const bug = () => Promise.reject(new TypeError('bug'));
    await swallow(breaker.execute(bug, { classify: () => 'ignore' }));

    expect(breaker.snapshot().state).toBe('HALF_OPEN');
    await expect(breaker.execute(ok)).resolves.toBe('ok'); // slot khali tha, doosri test request chali
  });
});

describe('withCircuitBreaker', () => {
  const base = {
    latencyMs: [10, 20],
    timeoutMs: 3000,
    downRate: 0,
    timeoutRate: 0,
    failureRate: 0,
    declineRate: 0,
    processedOnTimeoutRate: 0,
  };
  const makeGateway = (overrides = {}) =>
    createGateway({
      name: 'T',
      profile: { ...base, ...overrides },
      rng: () => 0.5,
      sleep: jest.fn().mockResolvedValue(),
    });
  const pay = (id) => ({ paymentId: id, amount: 49900, currency: 'INR' });

  it('passes successful charges through', async () => {
    const gateway = withCircuitBreaker(makeGateway(), make());
    await expect(gateway.charge(pay('a'))).resolves.toMatchObject({ status: 'SUCCESS' });
  });

  it('stops calling the real gateway once the circuit is open', async () => {
    const real = makeGateway();
    real.setMode('FAIL');
    const spy = jest.spyOn(real, 'charge');
    const gateway = withCircuitBreaker(real, make());

    const codes = [];
    for (let i = 0; i < 5; i += 1) {
      try {
        await gateway.charge(pay(`p${i}`));
      } catch (err) {
        codes.push(err.code);
      }
    }
    expect(codes).toEqual([
      'GATEWAY_FAILURE',
      'GATEWAY_FAILURE',
      'GATEWAY_FAILURE',
      'CIRCUIT_OPEN',
      'CIRCUIT_OPEN',
    ]);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('does not count declines as failures', async () => {
    const breaker = make();
    const gateway = withCircuitBreaker(makeGateway({ declineRate: 1 }), breaker);
    for (let i = 0; i < 5; i += 1) {
      await expect(gateway.charge(pay(`d${i}`))).rejects.toMatchObject({ code: 'GATEWAY_DECLINED' });
    }
    expect(breaker.snapshot().state).toBe('CLOSED');
  });

  it('recovers when the gateway comes back', async () => {
    const real = makeGateway();
    const breaker = make();
    const gateway = withCircuitBreaker(real, breaker);

    real.setMode('FAIL');
    for (let i = 0; i < 3; i += 1) await swallow(gateway.charge(pay(`f${i}`)));
    expect(breaker.snapshot().state).toBe('OPEN');

    real.setMode('NORMAL');
    t = 1000;
    await expect(gateway.charge(pay('back'))).resolves.toMatchObject({ status: 'SUCCESS' });
    expect(breaker.snapshot().state).toBe('CLOSED');
  });
});

describe('breaker registry', () => {
  it('returns the same breaker for the same gateway name', () => {
    expect(getBreaker('A')).toBe(getBreaker('A'));
    expect(getBreaker('A')).not.toBe(getBreaker('B'));
  });

  it('lists a snapshot of every breaker', () => {
    getBreaker('A');
    getBreaker('B');
    expect(breakerSnapshots().map((s) => s.name)).toEqual(['A', 'B']);
    expect(breakerSnapshots().every((s) => s.state === 'CLOSED')).toBe(true);
  });
});