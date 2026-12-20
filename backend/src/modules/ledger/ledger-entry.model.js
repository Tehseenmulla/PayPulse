const mongoose = require('mongoose');
const { makeImmutable } = require('../../common/immutable');
const { ACCOUNTS, DIRECTIONS } = require('./accounts');

const ledgerEntrySchema = new mongoose.Schema(
  {
    transactionId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    paymentId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    account: { type: String, enum: ACCOUNTS, required: true },
    direction: { type: String, enum: DIRECTIONS, required: true },
    // Hamesha integer paise, aur 0 se bada
    amount: {
      type: Number,
      required: true,
      validate: {
        validator: (v) => Number.isInteger(v) && v > 0,
        message: 'amount must be a positive integer (paise)',
      },
    },
    currency: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

makeImmutable(ledgerEntrySchema, 'Ledger entries');

const LedgerEntry = mongoose.model('LedgerEntry', ledgerEntrySchema);

module.exports = { LedgerEntry };