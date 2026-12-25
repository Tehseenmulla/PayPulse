const mongoose = require('mongoose');
const { getEvents } = require('../events/event.service');
const { rebuildPayment } = require('../events/projection');
const { LedgerTransaction } = require('../ledger/ledger-transaction.model');
const { collectGatewayRecords } = require('../reconciliation/reconciliation.service');
const { buildAutopsy } = require('./autopsy');
const { ApiError } = require('../../common/errors');

// Merchant ke liye payment ki autopsy. Doosre merchant ka ya na-maujood payment: dono par 404.
async function getAutopsy({ merchantId, paymentId }) {
  if (!mongoose.isValidObjectId(paymentId)) throw new ApiError(404, 'Payment not found');

  const events = await getEvents(paymentId);
  if (!events.length || events[0].data.merchantId !== merchantId) {
    throw new ApiError(404, 'Payment not found');
  }

  const state = rebuildPayment(events);
  const ledgerPosted = Boolean(
    await LedgerTransaction.exists({ paymentId, type: 'PAYMENT_SETTLEMENT' })
  );
  const gatewayRecords = collectGatewayRecords().filter(
    (r) => String(r.paymentId) === String(paymentId)
  );

  return buildAutopsy({ events, state, ledgerPosted, gatewayRecords });
}

module.exports = { getAutopsy };