const mongoose = require('mongoose');
const { makeImmutable } = require('../../common/immutable');

const ledgerTransactionSchema = new mongoose.Schema(
  {
    // Duplicate posting ka asli rokne wala: ek postingKey sirf ek baar (jaise "settle:<paymentId>")
    postingKey: { type: String, required: true, unique: true },
    paymentId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    type: { type: String, enum: ['PAYMENT_SETTLEMENT', 'REVERSAL'], required: true },
    currency: { type: String, required: true },
    // Total debit (jo total credit ke barabar hota hai), paise mein
    amount: { type: Number, required: true },
    reversalOf: { type: mongoose.Schema.Types.ObjectId, ref: 'LedgerTransaction' },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

makeImmutable(ledgerTransactionSchema, 'Ledger transactions');

const LedgerTransaction = mongoose.model('LedgerTransaction', ledgerTransactionSchema);

module.exports = { LedgerTransaction };