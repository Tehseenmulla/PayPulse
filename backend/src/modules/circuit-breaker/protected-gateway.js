const { GatewayError } = require('../gateways/gateway-error');

// Gateway ki kaun si galti breaker ke liye failure hai
function classifyGatewayError(err) {
  if (!(err instanceof GatewayError)) return 'ignore'; // hamare code ki bug, gateway ki sehat ka sabut nahi
  if (err.code === 'GATEWAY_DECLINED') return 'success'; // gateway ne jawab diya, wo theek hai
  return 'failure'; // down, timeout, soft failure
}

// Gateway ko breaker ke andar lapetta hai. Bahar se wahi interface: name aur charge.
function withCircuitBreaker(gateway, breaker) {
  return {
    name: gateway.name,
    breaker,
    charge: (payment) =>
      breaker.execute(() => gateway.charge(payment), { classify: classifyGatewayError }),
    getRecords: () => (gateway.getRecords ? gateway.getRecords() : []),
  };
}

module.exports = { withCircuitBreaker, classifyGatewayError };
