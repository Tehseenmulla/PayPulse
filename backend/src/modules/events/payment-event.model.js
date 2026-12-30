const mongoose = require('mongoose');

const EVENT_TYPES = [
  'PaymentCreated',
  'PaymentProcessingStarted',
  'PaymentRetryScheduled',
  'PaymentSucceeded',
  'PaymentFailed',
  'PaymentReplayed',
];

const paymentEventSchema = new mongoose.Schema(
  {
    paymentId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'Payment' },
    // Har payment ki apni numbering: 1, 2, 3... (stream ka version)
    sequence: { type: Number, required: true, min: 1 },
    type: { type: String, enum: EVENT_TYPES, required: true },
    data: { type: mongoose.Schema.Types.Mixed, default: {} },
    // Event ke format ka version (abhi sab 1). Baad mein format badle to kaam aayega.
    schemaVersion: { type: Number, default: 1 },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

// Optimistic concurrency: ek payment ka ek sequence number sirf ek baar.
// Do writers ek saath aaye to database ek ko rok dega.
paymentEventSchema.index({ paymentId: 1, sequence: 1 }, { unique: true });

// Events immutable hain: purane event par save karne par error
paymentEventSchema.pre('save', function () {
  if (!this.isNew) throw new Error('Events are immutable and cannot be modified');
});

// Update aur delete ke saare tareeke block
const BLOCKED_OPERATIONS = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
];
paymentEventSchema.pre(BLOCKED_OPERATIONS, function () {
  throw new Error('Events are immutable and cannot be modified or deleted');
});

const PaymentEvent = mongoose.model('PaymentEvent', paymentEventSchema);

module.exports = { PaymentEvent, EVENT_TYPES };