const { CircuitBreaker } = require('./circuit-breaker');
const { withCircuitBreaker } = require('./protected-gateway');
const { getGateway } = require('../gateways/registry');

const DEFAULTS = { failureThreshold: 5, openDurationMs: 10000 };
const breakers = new Map();

// Har gateway ka ek breaker
function getBreaker(name, options = {}) {
  if (!breakers.has(name)) {
    breakers.set(name, new CircuitBreaker({ name, ...DEFAULTS, ...options }));
  }
  return breakers.get(name);
}

function getProtectedGateway(name) {
  return withCircuitBreaker(getGateway(name), getBreaker(name));
}

function breakerSnapshots() {
  return [...breakers.values()].map((b) => b.snapshot());
}

function resetBreakers() {
  breakers.clear();
}

module.exports = { getBreaker, getProtectedGateway, breakerSnapshots, resetBreakers };