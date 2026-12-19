const mongoose = require('mongoose');

const idempotencySchema = new mongoose.Schema(
  {
    merchantId: { type: String, required: true },
    key: { type: String, required: true },
    // Request body ka hash: same key par alag payload aaye to conflict pakadne ke liye
    requestHash: { type: String, required: true },
    state: { type: String, enum: ['IN_PROGRESS', 'COMPLETED'], default: 'IN_PROGRESS' },
    responseStatus: { type: Number },
    responseBody: { type: mongoose.Schema.Types.Mixed },
    paymentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Payment' },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

// Asli suraksha yahan hai: ek merchant ki ek key sirf ek baar. Race condition mein bhi DB rok dega.
idempotencySchema.index({ merchantId: 1, key: 1 }, { unique: true });

// TTL index: expiresAt guzarne ke baad MongoDB record apne aap delete kar deta hai
idempotencySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const IdempotencyRecord = mongoose.model('IdempotencyRecord', idempotencySchema);

module.exports = { IdempotencyRecord };