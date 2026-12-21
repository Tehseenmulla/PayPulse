module.exports = {
  PAYMENT_QUEUE: 'payments',
  DLQ_QUEUE: 'payments-dlq',
  DEFAULT_PREFIX: 'paypulse', // Redis keys ka prefix. Tests alag prefix use karte hain.
  DEFAULT_MAX_ATTEMPTS: 5,
  DEFAULT_BACKOFF_MS: 1000, // exponential: 1s, 2s, 4s, 8s...
};