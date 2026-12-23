const { Payment } = require('../payments/payment.model');
const { getEvents } = require('../events/event.service');
const { rebuildPayment } = require('../events/projection');
const { LedgerTransaction } = require('../ledger/ledger-transaction.model');
const { listGateways } = require('../gateways/registry');

const DEFAULT_STALE_AFTER_MS = 10 * 60 * 1000; // 10 minute
const FINAL_STATUSES = ['SUCCESS', 'FAILED'];

// Saare gateways ke records ek list mein (har record par gateway ka naam)
function collectGatewayRecords() {
  return listGateways().flatMap((g) => g.getRecords().map((r) => ({ ...r, gateway: g.name })));
}

function mismatch(paymentId, type, severity, details, suggestedAction) {
  return { paymentId, type, severity, details, suggestedAction };
}

// Payment, ledger aur gateway ka hisaab milata hai. Sirf report banata hai, kuch badalta nahi.
async function reconcile({
  gatewayRecords = collectGatewayRecords(),
  staleAfterMs = DEFAULT_STALE_AFTER_MS,
  now = () => Date.now(),
} = {}) {
  const payments = await Payment.find().select('_id').lean();
  const knownIds = new Set(payments.map((p) => String(p._id)));

  // Ledger: paymentId -> settlement transaction
  const ledgerByPayment = new Map();
  const settlements = await LedgerTransaction.find({ type: 'PAYMENT_SETTLEMENT' }).lean();
  for (const tx of settlements) ledgerByPayment.set(String(tx.paymentId), tx);

  // Gateway: paymentId -> successful charge record
  const gatewayByPayment = new Map();
  for (const rec of gatewayRecords) {
    if (rec.status === 'SUCCESS') gatewayByPayment.set(String(rec.paymentId), rec);
  }

  const mismatches = [];

  for (const p of payments) {
    const id = String(p._id);
    const events = await getEvents(p._id);

    if (!events.length) {
      mismatches.push(
        mismatch(id, 'PAYMENT_WITHOUT_EVENTS', 'high', {}, 'MANUAL_REVIEW: payment has no event history')
      );
      continue;
    }

    let state;
    try {
      state = rebuildPayment(events);
    } catch (err) {
      mismatches.push(
        mismatch(id, 'CORRUPT_EVENT_STREAM', 'high', { error: err.message }, 'MANUAL_REVIEW: event history is invalid')
      );
      continue;
    }

    const lastEvent = events[events.length - 1];

    // Abhi chal rahi payment: tabhi report karo jab bahut purani ho
    if (!FINAL_STATUSES.includes(state.status)) {
      const ageMs = now() - new Date(lastEvent.createdAt).getTime();
      if (ageMs > staleAfterMs) {
        mismatches.push(
          mismatch(
            id,
            'STUCK_PAYMENT',
            'medium',
            { status: state.status, ageMs },
            'INVESTIGATE: payment has not progressed, check the queue and the DLQ'
          )
        );
      }
      continue;
    }

    const ledger = ledgerByPayment.get(id);
    const gw = gatewayByPayment.get(id);

    if (state.status === 'SUCCESS') {
      if (!ledger) {
        mismatches.push(
          mismatch(
            id,
            'SUCCESS_WITHOUT_LEDGER',
            'high',
            { gatewayRef: gw ? gw.gatewayRef : null },
            gw
              ? 'SAFE_TO_REPAIR: post the missing settlement (the gateway confirms the charge)'
              : 'MANUAL_REVIEW: no ledger posting and no gateway record'
          )
        );
      }
      if (!gw) {
        mismatches.push(
          mismatch(
            id,
            'SUCCESS_WITHOUT_GATEWAY_RECORD',
            'high',
            {},
            'MANUAL_REVIEW: payment is SUCCESS but the gateway has no charge'
          )
        );
      }
    } else {
      // FAILED
      if (gw) {
        mismatches.push(
          mismatch(
            id,
            'GATEWAY_CHARGED_NOT_SUCCESS',
            'high',
            {
              gateway: gw.gateway,
              gatewayRef: gw.gatewayRef,
              amount: gw.amount,
              uncertain: Boolean(lastEvent.data && lastEvent.data.uncertain),
              reason: state.failureReason,
            },
            'MANUAL_REVIEW: the gateway charged the money; complete the payment or refund at the gateway'
          )
        );
      }
      if (ledger) {
        mismatches.push(
          mismatch(
            id,
            'LEDGER_FOR_UNSUCCESSFUL_PAYMENT',
            'high',
            { transactionId: String(ledger._id) },
            'MANUAL_REVIEW: reverse the settlement or correct the payment status'
          )
        );
      }
    }

    // Raqam aur currency teeno jagah ek jaisi honi chahiye
    const expected = { amount: state.amount, currency: state.currency };
    if (ledger && (ledger.amount !== expected.amount || ledger.currency !== expected.currency)) {
      mismatches.push(
        mismatch(
          id,
          'AMOUNT_MISMATCH',
          'high',
          { source: 'ledger', expected, actual: { amount: ledger.amount, currency: ledger.currency } },
          'MANUAL_REVIEW: amounts disagree'
        )
      );
    }
    if (gw && (gw.amount !== expected.amount || gw.currency !== expected.currency)) {
      mismatches.push(
        mismatch(
          id,
          'AMOUNT_MISMATCH',
          'high',
          { source: 'gateway', expected, actual: { amount: gw.amount, currency: gw.currency } },
          'MANUAL_REVIEW: amounts disagree'
        )
      );
    }
  }

  // Jinka hamare paas payment hi nahi
  for (const [id, tx] of ledgerByPayment) {
    if (!knownIds.has(id)) {
      mismatches.push(
        mismatch(id, 'ORPHAN_LEDGER_POSTING', 'high', { transactionId: String(tx._id) }, 'MANUAL_REVIEW: ledger posting for an unknown payment')
      );
    }
  }
  for (const [id, rec] of gatewayByPayment) {
    if (!knownIds.has(id)) {
      mismatches.push(
        mismatch(id, 'ORPHAN_GATEWAY_RECORD', 'high', { gateway: rec.gateway, gatewayRef: rec.gatewayRef }, 'MANUAL_REVIEW: gateway charged an unknown payment')
      );
    }
  }

  const byType = {};
  for (const m of mismatches) byType[m.type] = (byType[m.type] || 0) + 1;

  return { checked: payments.length, mismatches, byType };
}

module.exports = { reconcile, collectGatewayRecords };