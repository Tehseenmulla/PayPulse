const { OutboxMessage } = require('./outbox.model');

const RETRY_DELAY_MS = 1000;
const MAX_RETRY_DELAY_MS = 60 * 1000;

// Message ko outbox mein likhta hai. Payment wali transaction ka session do, to dono saath commit honge.
async function addToOutbox({ type, payload }, { session } = {}) {
  const [message] = await OutboxMessage.create([{ type, payload }], session ? { session } : {});
  return message;
}

// Due PENDING messages ko publish karta hai (sabse purana pehle).
// publish(message) fail ho to message PENDING hi rehta hai aur backoff ke baad dobara try hota hai.
async function publishPending({ publish, batchSize = 50 }) {
  const due = await OutboxMessage.find({ status: 'PENDING', availableAt: { $lte: new Date() } })
    .sort({ createdAt: 1, _id: 1 })
    .limit(batchSize);

  let published = 0;
  let failed = 0;

  for (const message of due) {
    try {
      await publish(message);
      await OutboxMessage.updateOne(
        { _id: message._id, status: 'PENDING' },
        { status: 'PUBLISHED', publishedAt: new Date() }
      );
      published += 1;
    } catch (err) {
      failed += 1;
      const delay = Math.min(RETRY_DELAY_MS * 2 ** message.attempts, MAX_RETRY_DELAY_MS);
      await OutboxMessage.updateOne(
        { _id: message._id },
        {
          $inc: { attempts: 1 },
          lastError: err.message,
          availableAt: new Date(Date.now() + delay),
        }
      );
    }
  }

  return { published, failed };
}

module.exports = { addToOutbox, publishPending };