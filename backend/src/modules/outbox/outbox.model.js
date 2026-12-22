const mongoose = require('mongoose');

// Outbox: "ye kaam karna baaki hai" ki list. Payment ke saath hi, usi transaction mein likhi jaati hai.
const outboxSchema = new mongoose.Schema(
  {
    type: { type: String, required: true }, // abhi sirf PROCESS_PAYMENT
    payload: { type: mongoose.Schema.Types.Mixed, required: true },
    status: { type: String, enum: ['PENDING', 'PUBLISHED'], default: 'PENDING' },
    attempts: { type: Number, default: 0 },
    lastError: { type: String },
    // Is waqt ke baad hi dobara try hoga (failure par backoff)
    availableAt: { type: Date, default: Date.now },
    publishedAt: { type: Date },
  },
  { timestamps: true }
);

outboxSchema.index({ status: 1, availableAt: 1 });

const OutboxMessage = mongoose.model('OutboxMessage', outboxSchema);

module.exports = { OutboxMessage };