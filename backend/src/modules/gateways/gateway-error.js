// Gateway ke errors. retryable batata hai ki dobara koshish karna sahi hai ya nahi.
class GatewayError extends Error {
  constructor(code, message, { retryable }) {
    super(message);
    this.name = 'GatewayError';
    this.code = code;
    this.retryable = retryable;
  }
}

module.exports = { GatewayError };