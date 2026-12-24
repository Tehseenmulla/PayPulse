const { createRouter } = require('./router');
const { listGateways } = require('../gateways/registry');
const { getBreaker } = require('../circuit-breaker/registry');

let router = null;

// App ka ek router: asli gateways A, B, C aur unke breakers ke saath
function getRouter(options = {}) {
  if (!router) {
    const gateways = {};
    const breakers = {};
    for (const gateway of listGateways()) {
      gateways[gateway.name] = gateway;
      breakers[gateway.name] = getBreaker(gateway.name);
    }
    router = createRouter({ gateways, breakers, ...options });
  }
  return router;
}

function resetRouter() {
  router = null;
}

module.exports = { getRouter, resetRouter };