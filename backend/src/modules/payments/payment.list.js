const { Payment } = require('./payment.model');

// Merchant ki latest payments (naya pehle). Status Payment ke read-model se aata hai.
async function listPayments({ merchantId, limit = 20 }) {
  const payments = await Payment.find({ merchantId }).sort({ _id: -1 }).limit(limit).lean();
  return payments.map((p) => ({
    id: String(p._id),
    amount: p.amount,
    currency: p.currency,
    status: p.status,
    createdAt: p.createdAt,
  }));
}

module.exports = { listPayments };