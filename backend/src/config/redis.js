const IORedis = require('ioredis');

// BullMQ ko ek Redis connection chahiye. Worker ke liye maxRetriesPerRequest null zaroori hai.
function createRedisConnection() {
  const url = process.env.REDIS_URL || 'redis://localhost:6379';
  return new IORedis(url, { maxRetriesPerRequest: null });
}

module.exports = { createRedisConnection };