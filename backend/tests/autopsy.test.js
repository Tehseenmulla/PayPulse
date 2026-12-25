const { buildAutopsy } = require('../src/modules/autopsy/autopsy');
const { rebuildPayment } = require('../src/modules/events/projection');

const ev = (sequence, type, data = {}) => ({ paymentId: 'p1', sequence, type, data });
const created = ev(1, 'PaymentCreated', { merchantId: 'm1', amount: 49900, currency: 'INR' });

const routingData = (mode = 'EXPLOIT') => ({ mode, explanation: `mode ${mode}`, scores: {}, skipped: [] });
const started = (seq, gateway, attempt, mode) =>
  ev(seq, 'PaymentProcessingStarted', { gateway, attempt, routing: routingData(mode) });
const retry = (seq, gateway, code, attempt) =>
  ev(seq, 'PaymentRetryScheduled', { gateway, code, attempt });

function report(events, extra = {}) {
  return buildAutopsy({
    events,
    state: rebuildPayment(events),
    ledgerPosted: false,
    gatewayRecords: [],
    ...extra,
  });
}

const findingCodes = (r) => r.findings.map((f) => f.code);

describe('buildAutopsy: successful payments', () => {
  it('explains a payment that succeeded on the first attempt', () => {
    const r = report(
      [created, started(2, 'A', 1), ev(3, 'PaymentSucceeded', { gateway: 'A', gatewayRef: 'A-1', attempt: 1 })],
      { ledgerPosted: true }
    );
    expect(r.cause.category).toBe('SUCCEEDED');
    expect(r.money.status).toBe('SETTLED');
    expect(r.summary).toContain('attempt 1');
    expect(r.summary).toContain('gateway A');
    expect(r.recommendedAction).toBe('No action needed.');
    expect(r.findings).toEqual([]);
  });

  it('mentions the retries when a payment succeeded after failures', () => {
    const r = report(
      [
        created,
        started(2, 'A', 1),
        retry(3, 'A', 'GATEWAY_FAILURE', 1),
        started(4, 'A', 2),
        ev(5, 'PaymentSucceeded', { gateway: 'A', gatewayRef: 'A-1', attempt: 2 }),
      ],
      { ledgerPosted: true }
    );
    expect(r.summary).toContain('attempt 2');
    expect(r.summary).toContain('1 retry');
    expect(r.attempts).toMatchObject({ count: 2, retries: 1, gateways: ['A'], failureCodes: { GATEWAY_FAILURE: 1 } });
  });

  it('notices a failover to another gateway', () => {
    const r = report(
      [
        created,
        started(2, 'A', 1),
        retry(3, 'A', 'GATEWAY_FAILURE', 1),
        started(4, 'B', 2),
        ev(5, 'PaymentSucceeded', { gateway: 'B', gatewayRef: 'B-1', attempt: 2 }),
      ],
      { ledgerPosted: true }
    );
    expect(r.attempts.gateways).toEqual(['A', 'B']);
    expect(findingCodes(r)).toContain('GATEWAY_FAILOVER');
  });

  it('flags a SUCCESS payment that has no ledger settlement as at risk', () => {
    const r = report(
      [created, started(2, 'A', 1), ev(3, 'PaymentSucceeded', { gateway: 'A', gatewayRef: 'A-1', attempt: 1 })],
      { ledgerPosted: false }
    );
    expect(r.money.status).toBe('AT_RISK');
    expect(findingCodes(r)).toContain('SUCCESS_WITHOUT_LEDGER');
    expect(r.recommendedAction).toContain('Run reconciliation');
  });
});

describe('buildAutopsy: failed payments', () => {
  const declined = [
    created,
    started(2, 'A', 1),
    ev(3, 'PaymentFailed', { gateway: 'A', code: 'GATEWAY_DECLINED', reason: 'GATEWAY_DECLINED', attempt: 1 }),
  ];

  it('explains a decline and says the customer was not charged', () => {
    const r = report(declined);
    expect(r.cause.category).toBe('DECLINED');
    expect(r.money.status).toBe('SAFE_NOT_CHARGED');
    expect(r.recommendedAction).toContain('different payment method');
  });

  it('explains a payment whose retries ran out on gateway errors', () => {
    const r = report([
      created,
      started(2, 'A', 1),
      retry(3, 'A', 'GATEWAY_FAILURE', 1),
      started(4, 'A', 2),
      ev(5, 'PaymentFailed', {
        gateway: 'A',
        code: 'GATEWAY_FAILURE',
        reason: 'GATEWAY_FAILURE',
        attempt: 2,
        attemptsExhausted: true,
        uncertain: false,
      }),
    ]);
    expect(r.cause.category).toBe('GATEWAY_ERRORS');
    expect(r.money.status).toBe('SAFE_NOT_CHARGED');
    expect(findingCodes(r)).toContain('RETRIES_EXHAUSTED');
    expect(r.recommendedAction).toContain('DLQ');
  });

  it('explains a payment that failed because circuits were open', () => {
    const r = report([
      created,
      started(2, 'A', 1),
      retry(3, 'A', 'CIRCUIT_OPEN', 1),
      started(4, 'A', 2),
      ev(5, 'PaymentFailed', {
        gateway: 'A',
        code: 'CIRCUIT_OPEN',
        reason: 'CIRCUIT_OPEN',
        attempt: 2,
        attemptsExhausted: true,
        uncertain: false,
      }),
    ]);
    expect(r.cause.category).toBe('GATEWAY_UNAVAILABLE');
    expect(findingCodes(r)).toContain('CIRCUIT_OPEN_REJECTIONS');
  });

  const uncertainStream = [
    created,
    started(2, 'A', 1),
    retry(3, 'A', 'GATEWAY_TIMEOUT', 1),
    started(4, 'A', 2),
    ev(5, 'PaymentFailed', {
      gateway: 'A',
      code: 'GATEWAY_DOWN',
      reason: 'GATEWAY_DOWN',
      attempt: 2,
      attemptsExhausted: true,
      uncertain: true,
    }),
  ];

  it('treats a payment with an earlier timeout as uncertain, not safe', () => {
    const r = report(uncertainStream);
    expect(r.cause.category).toBe('UNCERTAIN_TIMEOUT');
    expect(r.money.status).toBe('UNCERTAIN');
    expect(findingCodes(r)).toContain('RETRIED_AFTER_TIMEOUT');
    expect(r.recommendedAction).toContain('Do not retry blindly');
  });

  it('marks the money at risk when the gateway really charged an uncertain payment', () => {
    const r = report(uncertainStream, {
      gatewayRecords: [{ paymentId: 'p1', gatewayRef: 'A-1', status: 'SUCCESS' }],
    });
    expect(r.money.status).toBe('AT_RISK');
    expect(findingCodes(r)).toContain('GATEWAY_CHARGED_NOT_SETTLED');
  });

  it('marks the money at risk when the ledger has a settlement for a failed payment', () => {
    const r = report(declined, { ledgerPosted: true });
    expect(r.money.status).toBe('AT_RISK');
    expect(findingCodes(r)).toContain('LEDGER_WITHOUT_SUCCESS');
  });
});

describe('buildAutopsy: payments in flight', () => {
  it('describes a payment that is retrying', () => {
    const r = report([created, started(2, 'A', 1), retry(3, 'A', 'GATEWAY_FAILURE', 1)]);
    expect(r.status).toBe('RETRYING');
    expect(r.cause.category).toBe('IN_PROGRESS');
    expect(r.money.status).toBe('IN_PROGRESS');
    expect(r.summary).toContain('1 retry');
  });

  it('describes a payment that has not started yet', () => {
    const r = report([created]);
    expect(r.cause.category).toBe('IN_PROGRESS');
    expect(r.attempts).toMatchObject({ count: 0, retries: 0, gateways: [] });
    expect(r.summary).toContain('0 retries');
  });
});

describe('buildAutopsy: routing and timeline', () => {
  it('lists the routing decision of each attempt and notices a pinned retry', () => {
    const r = report([
      created,
      started(2, 'B', 1, 'EXPLOIT'),
      retry(3, 'B', 'GATEWAY_TIMEOUT', 1),
      started(4, 'B', 2, 'PINNED'),
    ]);
    expect(r.routing).toEqual([
      { attempt: 1, gateway: 'B', mode: 'EXPLOIT', explanation: 'mode EXPLOIT' },
      { attempt: 2, gateway: 'B', mode: 'PINNED', explanation: 'mode PINNED' },
    ]);
    expect(findingCodes(r)).toContain('PINNED_RETRY');
  });

  it('gives one timeline entry per event, in order', () => {
    const events = [
      created,
      started(2, 'A', 1),
      ev(3, 'PaymentSucceeded', { gateway: 'A', gatewayRef: 'A-1', attempt: 1 }),
    ];
    const r = report(events, { ledgerPosted: true });
    expect(r.timeline.map((t) => t.type)).toEqual(events.map((e) => e.type));
    expect(r.timeline.map((t) => t.sequence)).toEqual([1, 2, 3]);
  });
});