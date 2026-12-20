const { createGateway } = require('./gateway.simulator');

// Teeno gateways ka alag swabhav. Rates 0 se 1 ke beech (0.05 = 5%).
const PROFILES = {
  // A: bharosemand, beech ki speed
  A: { latencyMs: [100, 300], timeoutMs: 3000, downRate: 0.01, timeoutRate: 0.02, failureRate: 0.03, declineRate: 0.02, processedOnTimeoutRate: 0.5 },
  // B: tez par bhaari failure rate
  B: { latencyMs: [50, 150], timeoutMs: 3000, downRate: 0.02, timeoutRate: 0.04, failureRate: 0.1, declineRate: 0.02, processedOnTimeoutRate: 0.5 },
  // C: dheema aur timeout zyada
  C: { latencyMs: [400, 900], timeoutMs: 3000, downRate: 0.01, timeoutRate: 0.08, failureRate: 0.04, declineRate: 0.02, processedOnTimeoutRate: 0.5 },
};

const gateways = Object.fromEntries(
  Object.entries(PROFILES).map(([name, profile]) => [name, createGateway({ name, profile })])
);

function getGateway(name) {
  const gateway = gateways[name];
  if (!gateway) throw new Error(`Unknown gateway: ${name}`);
  return gateway;
}

function listGateways() {
  return Object.values(gateways);
}

module.exports = { getGateway, listGateways, PROFILES };