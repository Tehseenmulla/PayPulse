const mongoose = require('mongoose');

const PAYMENT_STATUSES = ['CREATED', 'PROCESSING', 'SUCCESS', 'FAILED', 'RETRYING'];

const paymentSchema = new mongoose.Schema(
  {
    merchantId: { type: String, required: true, index: true },
    // Amount hamesha integer paise mein (floating point se paise ka hisaab bigad sakta hai)
    amount: {
      type: Number,
      required: true,
      validate: {
        validator: (v) => Number.isInteger(v) && v > 0,
        message: 'amount must be a positive integer (paise)',
      },
    },
    currency: { type: String, default: 'INR' },
    status: { type: String, enum: PAYMENT_STATUSES, default: 'CREATED' },
  },
  { timestamps: true }
);

const Payment = mongoose.model('Payment', paymentSchema);

module.exports = { Payment, PAYMENT_STATUSES };