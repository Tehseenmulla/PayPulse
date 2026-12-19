const { rebuildPayment } = require('../src/modules/events/projection');

const ev = (sequence, type, data = {}) => ({ paymentId: 'p1', sequence, type, data });
const created = ev(1, 'PaymentCreated', { merchantId: 'm1', amount: 49900, currency: 'INR' });

describe('rebuildPayment', () => {
  it('returns null for an empty stream', () => {
    expect(rebuildPayment([])).toBeNull();
  });

  it('rebuilds CREATED from the first event', () => {
    expect(rebuildPayment([created])).toMatchObject({
      merchantId: 'm1',
      amount: 49900,
      currency: 'INR',
      status: 'CREATED',
      version: 1,
    });
  });

  it('rebuilds SUCCESS after processing and success', () => {
    const state = rebuildPayment([
      created,
      ev(2, 'PaymentProcessingStarted'),
      ev(3, 'PaymentSucceeded'),
    ]);
    expect(state.status).toBe('SUCCESS');
    expect(state.version).toBe(3);
  });

  it('counts retries', () => {
    const state = rebuildPayment([
      created,
      ev(2, 'PaymentProcessingStarted'),
      ev(3, 'PaymentRetryScheduled'),
      ev(4, 'PaymentProcessingStarted'),
      ev(5, 'PaymentRetryScheduled'),
      ev(6, 'PaymentProcessingStarted'),
      ev(7, 'PaymentSucceeded'),
    ]);
    expect(state.retryCount).toBe(2);
    expect(state.status).toBe('SUCCESS');
    expect(state.version).toBe(7);
  });

  it('records the failure reason', () => {
    const state = rebuildPayment([
      created,
      ev(2, 'PaymentProcessingStarted'),
      ev(3, 'PaymentFailed', { reason: 'GATEWAY_TIMEOUT' }),
    ]);
    expect(state.status).toBe('FAILED');
    expect(state.failureReason).toBe('GATEWAY_TIMEOUT');
  });

  it('rejects an invalid transition inside the stream', () => {
    expect(() => rebuildPayment([created, ev(2, 'PaymentSucceeded')])).toThrow(/CREATED -> SUCCESS/);
  });

  it('rejects a stream with a gap', () => {
    expect(() => rebuildPayment([created, ev(3, 'PaymentProcessingStarted')])).toThrow(/Gap/);
  });

  it('rejects a stream that does not start with PaymentCreated', () => {
    expect(() => rebuildPayment([ev(1, 'PaymentProcessingStarted')])).toThrow(/must start/);
  });

  it('rejects an unknown event type', () => {
    expect(() => rebuildPayment([created, ev(2, 'PaymentTeleported')])).toThrow(/Unknown event type/);
  });
});