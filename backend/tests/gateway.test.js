const { createGateway } = require('../src/modules/gateways/gateway.simulator');
const { getGateway, listGateways } = require('../src/modules/gateways/registry');

// Base profile mein koi failure nahi. Har test sirf wahi badalta hai jo use chahiye.
const base = {
  latencyMs: [10, 20],
  timeoutMs: 3000,
  downRate: 0,
  timeoutRate: 0,
  failureRate: 0,
  declineRate: 0,
  processedOnTimeoutRate: 0,
};

// rng hamesha 0.5: rate 0 kabhi trigger nahi, rate 1 hamesha trigger. Sleep nakli, to test turant chalte hain.
function make(overrides = {}) {
  const sleep = jest.fn().mockResolvedValue();
  const gateway = createGateway({
    name: 'T',
    profile: { ...base, ...overrides },
    rng: () => 0.5,
    sleep,
  });
  return { gateway, sleep };
}

const pay = (id = 'p1') => ({ paymentId: id, amount: 49900, currency: 'INR' });

describe('gateway simulator', () => {
  it('charges successfully when nothing goes wrong', async () => {
    const { gateway } = make();
    const res = await gateway.charge(pay());
    expect(res).toMatchObject({
      gateway: 'T',
      gatewayRef: 'T-1',
      status: 'SUCCESS',
      amount: 49900,
      replayed: false,
      latencyMs: 15,
    });
    expect(gateway.getRecords()).toHaveLength(1);
  });

  it('returns the earlier result for the same payment instead of charging twice', async () => {
    const { gateway } = make();
    const first = await gateway.charge(pay());
    const second = await gateway.charge(pay());
    expect(second.replayed).toBe(true);
    expect(second.gatewayRef).toBe(first.gatewayRef);
    expect(gateway.getRecords()).toHaveLength(1);
  });

  it('gives different references to different payments', async () => {
    const { gateway } = make();
    const a = await gateway.charge(pay('a'));
    const b = await gateway.charge(pay('b'));
    expect(a.gatewayRef).toBe('T-1');
    expect(b.gatewayRef).toBe('T-2');
  });

  it('is unavailable in DOWN mode (retryable) and records nothing', async () => {
    const { gateway } = make();
    gateway.setMode('DOWN');
    await expect(gateway.charge(pay())).rejects.toMatchObject({ code: 'GATEWAY_DOWN', retryable: true });
    expect(gateway.getRecords()).toHaveLength(0);
  });

  it('can be down by chance (downRate 1)', async () => {
    const { gateway } = make({ downRate: 1 });
    await expect(gateway.charge(pay())).rejects.toMatchObject({ code: 'GATEWAY_DOWN' });
  });

  it('times out without processing the payment', async () => {
    const { gateway, sleep } = make({ timeoutRate: 1, processedOnTimeoutRate: 0 });
    await expect(gateway.charge(pay())).rejects.toMatchObject({ code: 'GATEWAY_TIMEOUT', retryable: true });
    expect(sleep).toHaveBeenCalledWith(3000);
    expect(gateway.getRecords()).toHaveLength(0);
  });

  it('can time out AFTER processing: money moved, response lost, retry is safe', async () => {
    const { gateway } = make({ timeoutRate: 1, processedOnTimeoutRate: 1 });
    await expect(gateway.charge(pay())).rejects.toMatchObject({ code: 'GATEWAY_TIMEOUT' });

    // Gateway ke hisaab mein charge ho chuka hai, bhale hamein response nahi mila
    expect(gateway.getRecords()).toHaveLength(1);

    const retry = await gateway.charge(pay());
    expect(retry).toMatchObject({ status: 'SUCCESS', replayed: true });
    expect(gateway.getRecords()).toHaveLength(1);
  });

  it('fails softly (retryable) and records nothing', async () => {
    const { gateway } = make({ failureRate: 1 });
    await expect(gateway.charge(pay())).rejects.toMatchObject({ code: 'GATEWAY_FAILURE', retryable: true });
    expect(gateway.getRecords()).toHaveLength(0);
  });

  it('declines without allowing retry', async () => {
    const { gateway } = make({ declineRate: 1 });
    await expect(gateway.charge(pay())).rejects.toMatchObject({ code: 'GATEWAY_DECLINED', retryable: false });
    expect(gateway.getRecords()).toHaveLength(0);
  });

  it('is much slower in SLOW mode but still succeeds', async () => {
    const { gateway, sleep } = make();
    gateway.setMode('SLOW');
    const res = await gateway.charge(pay());
    expect(sleep).toHaveBeenCalledWith(100);
    expect(res.status).toBe('SUCCESS');
  });

  it('obeys forced FAIL and TIMEOUT modes', async () => {
    const { gateway } = make();
    gateway.setMode('FAIL');
    await expect(gateway.charge(pay('a'))).rejects.toMatchObject({ code: 'GATEWAY_FAILURE' });
    gateway.setMode('TIMEOUT');
    await expect(gateway.charge(pay('b'))).rejects.toMatchObject({ code: 'GATEWAY_TIMEOUT' });
  });

  it('rejects an unknown mode', () => {
    const { gateway } = make();
    expect(() => gateway.setMode('EXPLODE')).toThrow(/Unknown gateway mode/);
  });

  it('reset clears the mode and all records', async () => {
    const { gateway } = make();
    await gateway.charge(pay());
    gateway.setMode('DOWN');
    gateway.reset();
    expect(gateway.getMode()).toBe('NORMAL');
    expect(gateway.getRecords()).toHaveLength(0);
  });
});

describe('gateway registry', () => {
  it('has three gateways named A, B and C', () => {
    expect(listGateways().map((g) => g.name)).toEqual(['A', 'B', 'C']);
  });

  it('throws for an unknown gateway', () => {
    expect(() => getGateway('Z')).toThrow(/Unknown gateway/);
  });
});