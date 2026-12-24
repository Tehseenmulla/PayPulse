const { GatewayError } = require('../gateways/gateway-error');

const CLOSED = 'CLOSED';
const OPEN = 'OPEN';
const HALF_OPEN = 'HALF_OPEN';

// Teen states wala circuit breaker. now (ghadi) bahar se de sakte ho, taaki tests mein waqt khud chalaya ja sake.
class CircuitBreaker {
  constructor({
    name = 'breaker',
    failureThreshold = 5, // lagataar itni failures par OPEN
    openDurationMs = 10000, // OPEN rehne ka waqt, uske baad ek test request
    now = () => Date.now(),
    onStateChange = () => {},
  } = {}) {
    this.name = name;
    this.failureThreshold = failureThreshold;
    this.openDurationMs = openDurationMs;
    this.now = now;
    this.onStateChange = onStateChange;

    this.state = CLOSED;
    this.failures = 0;
    this.openedAt = null;
    this.probeInFlight = false; // HALF_OPEN mein ek hi test request chal sakti hai
  }

  _transition(to) {
    if (this.state === to) return;
    const from = this.state;
    this.state = to;
    this.onStateChange({ name: this.name, from, to });
  }

  _open() {
    this.openedAt = this.now();
    this._transition(OPEN);
  }

  // Call karne se pehle poochho: kya request ja sakti hai?
  tryAcquire() {
    if (this.state === OPEN) {
      if (this.now() - this.openedAt < this.openDurationMs) return { allowed: false };
      this._transition(HALF_OPEN); // intezaar poora hua, test request ki baari
    }
    if (this.state === HALF_OPEN) {
      if (this.probeInFlight) return { allowed: false };
      this.probeInFlight = true;
      return { allowed: true, probe: true };
    }
    return { allowed: true, probe: false };
  }

  recordSuccess(permit) {
    if (permit.probe) {
      this.probeInFlight = false;
      this.failures = 0;
      this.openedAt = null;
      this._transition(CLOSED);
      return;
    }
    if (this.state === CLOSED) this.failures = 0;
  }

  recordFailure(permit) {
    if (permit.probe) {
      this.probeInFlight = false;
      this._open(); // test request fail: phir OPEN, intezaar dobara shuru
      return;
    }
    if (this.state !== CLOSED) return; // purani request ka nateeja, ab ginti nahi
    this.failures += 1;
    if (this.failures >= this.failureThreshold) this._open();
  }

  // Aisi galti jo gateway ki sehat ke baare mein kuch nahi batati
  recordIgnored(permit) {
    if (permit.probe) this.probeInFlight = false;
  }

  // fn ko breaker ke andar chalata hai. classify(err) 'failure', 'success' ya 'ignore' batata hai.
  async execute(fn, { classify = () => 'failure' } = {}) {
    const permit = this.tryAcquire();
    if (!permit.allowed) {
      throw new GatewayError('CIRCUIT_OPEN', `Circuit for gateway ${this.name} is open`, {
        retryable: true,
      });
    }
    try {
      const result = await fn();
      this.recordSuccess(permit);
      return result;
    } catch (err) {
      const kind = classify(err);
      if (kind === 'failure') this.recordFailure(permit);
      else if (kind === 'success') this.recordSuccess(permit);
      else this.recordIgnored(permit);
      throw err;
    }
      // Router ke liye: kya abhi is gateway ko request bhej sakte hain? State badle bina dekhta hai.
 
  }
    // Router ke liye: kya abhi is gateway ko request bhej sakte hain? State badle bina dekhta hai.
  isAvailable() {
    if (this.state === CLOSED) return true;
    if (this.state === OPEN) return this.now() - this.openedAt >= this.openDurationMs; // intezaar poora: test request ja sakti hai
    return !this.probeInFlight; // HALF_OPEN
  }

  // State tab badalti hai jab agli request aaye, isliye OPEN ka intezaar poora hone par bhi OPEN dikhega.
  snapshot() {
    return { name: this.name, state: this.state, failures: this.failures, openedAt: this.openedAt };
  }
}

module.exports = { CircuitBreaker, CLOSED, OPEN, HALF_OPEN };