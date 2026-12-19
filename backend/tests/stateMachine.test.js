const {
  TRANSITIONS,
  canTransition,
  assertTransition,
  isTerminal,
} = require('../src/modules/payments/payment.stateMachine');
const { PAYMENT_STATUSES } = require('../src/modules/payments/payment.model');

describe('payment state machine', () => {
  it('allows every transition listed in the table', () => {
    for (const [from, targets] of Object.entries(TRANSITIONS)) {
      for (const to of targets) expect(canTransition(from, to)).toBe(true);
    }
  });

  it('does not let a payment skip PROCESSING', () => {
    expect(canTransition('CREATED', 'SUCCESS')).toBe(false);
    expect(canTransition('CREATED', 'FAILED')).toBe(false);
  });

  it('treats SUCCESS and FAILED as final', () => {
    expect(isTerminal('SUCCESS')).toBe(true);
    expect(isTerminal('FAILED')).toBe(true);
    expect(canTransition('SUCCESS', 'FAILED')).toBe(false);
    expect(canTransition('FAILED', 'PROCESSING')).toBe(false);
  });

  it('does not go backwards', () => {
    expect(canTransition('PROCESSING', 'CREATED')).toBe(false);
    expect(canTransition('RETRYING', 'CREATED')).toBe(false);
  });

  it('rejects a transition to the same status', () => {
    expect(canTransition('CREATED', 'CREATED')).toBe(false);
    expect(canTransition('PROCESSING', 'PROCESSING')).toBe(false);
  });

  it('rejects unknown statuses', () => {
    expect(canTransition('CREATED', 'DONE')).toBe(false);
    expect(canTransition('PAID', 'SUCCESS')).toBe(false);
  });

  it('assertTransition throws a 409 for an invalid transition', () => {
    let error;
    try {
      assertTransition('CREATED', 'SUCCESS');
    } catch (e) {
      error = e;
    }
    expect(error).toBeDefined();
    expect(error.status).toBe(409);
    expect(error.message).toMatch(/CREATED -> SUCCESS/);
  });

  it('assertTransition does nothing for a valid transition', () => {
    expect(() => assertTransition('CREATED', 'PROCESSING')).not.toThrow();
  });

  it('covers exactly the statuses defined on the Payment model', () => {
    expect(Object.keys(TRANSITIONS).sort()).toEqual([...PAYMENT_STATUSES].sort());
    for (const targets of Object.values(TRANSITIONS)) {
      for (const t of targets) expect(PAYMENT_STATUSES).toContain(t);
    }
  });
});