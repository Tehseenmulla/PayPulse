const { GatewayError } = require('../gateways/gateway-error');

function withCircuitBreaker(gateway, breaker) {
  return {
    ...gateway,

    async charge(payment) {
      return breaker.execute(
        () => gateway.charge(payment),
        {
          classify: (err) => {
            // Retryable gateway errors indicate gateway health failure
            if (err instanceof GatewayError && err.retryable) {
              return 'failure';
            }

            // Declines and unrelated errors should not trip the breaker
            return 'ignore';
          },
        }
      );
    },
  };
}

module.exports = { withCircuitBreaker };
