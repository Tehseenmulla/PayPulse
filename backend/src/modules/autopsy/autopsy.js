const UNAVAILABLE_CODES = ['GATEWAY_DOWN', 'CIRCUIT_OPEN'];

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Payment ki kahani: events, ledger aur gateway ke records dekhkar rule-based report.
// gatewayRecords: sirf is payment ke gateway records (khaali ho to "gateway se koi charge nahi dikha").
function buildAutopsy({ events, state, ledgerPosted, gatewayRecords = [] }) {
  const dataOf = (e) => e.data || {};
  const started = events.filter((e) => e.type === 'PaymentProcessingStarted');
  const last = events[events.length - 1];
  const lastData = dataOf(last);
  const chargedAtGateway = gatewayRecords.some((r) => r.status === 'SUCCESS');

  const gatewaysUsed = [...new Set(started.map((e) => dataOf(e).gateway).filter(Boolean))];

  const failureCodes = {};
  for (const e of events) {
    const d = dataOf(e);
    if ((e.type === 'PaymentRetryScheduled' || e.type === 'PaymentFailed') && d.code) {
      failureCodes[d.code] = (failureCodes[d.code] || 0) + 1;
    }
  }

  const timeline = events.map((e) => {
    const d = dataOf(e);
    return {
      sequence: e.sequence,
      at: e.createdAt || null,
      type: e.type,
      gateway: d.gateway || null,
      code: d.code || null,
      attempt: d.attempt || null,
    };
  });

  const routing = started
    .filter((e) => dataOf(e).routing)
    .map((e) => ({
      attempt: dataOf(e).attempt,
      gateway: dataOf(e).gateway,
      mode: dataOf(e).routing.mode,
      explanation: dataOf(e).routing.explanation,
    }));

  // 1. Wajah ki category
  let category;
  let causeCode = null;
  let causeText;
  if (state.status === 'SUCCESS') {
    category = 'SUCCEEDED';
    causeText = 'The payment succeeded.';
  } else if (state.status === 'FAILED') {
    causeCode = lastData.reason || lastData.code || null;
    if (causeCode === 'GATEWAY_DECLINED') {
      category = 'DECLINED';
      causeText = 'The gateway declined the payment (for example a card problem). Retrying will not help.';
    } else if (lastData.uncertain) {
      category = 'UNCERTAIN_TIMEOUT';
      causeText =
        'At least one attempt timed out. The gateway may have charged the customer even though we never got a response.';
    } else if (UNAVAILABLE_CODES.includes(causeCode)) {
      category = 'GATEWAY_UNAVAILABLE';
      causeText = 'The gateway was down, or its circuit was open, on the last attempt.';
    } else if (causeCode === 'GATEWAY_FAILURE') {
      category = 'GATEWAY_ERRORS';
      causeText = 'The gateway returned an error on the last attempt, and the retries ran out.';
    } else {
      category = 'FAILED_OTHER';
      causeText = `The payment failed for a reason the rules do not recognise: ${causeCode}.`;
    }
  } else {
    category = 'IN_PROGRESS';
    causeText = `The payment is still being processed (status ${state.status}, ${plural(
      state.retryCount,
      'retry',
      'retries'
    )} so far).`;
  }

  // 2. Paisa safe hai ya nahi
  let money;
  if (state.status === 'SUCCESS') {
    money = ledgerPosted
      ? { status: 'SETTLED', explanation: 'The payment succeeded and the settlement is posted in the ledger.' }
      : { status: 'AT_RISK', explanation: 'The payment is SUCCESS but the ledger has no settlement for it.' };
  } else if (state.status === 'FAILED') {
    if (ledgerPosted) {
      money = { status: 'AT_RISK', explanation: 'The ledger shows a settlement for a payment that is FAILED.' };
    } else if (chargedAtGateway) {
      money = {
        status: 'AT_RISK',
        explanation: 'The gateway charged the customer, but the payment is FAILED and the ledger has nothing.',
      };
    } else if (lastData.uncertain) {
      money = {
        status: 'UNCERTAIN',
        explanation: 'A timeout happened, so the gateway may have charged. We have no proof either way.',
      };
    } else {
      money = { status: 'SAFE_NOT_CHARGED', explanation: 'No attempt reached a charge. The customer was not charged.' };
    }
  } else {
    money = { status: 'IN_PROGRESS', explanation: 'The payment has not finished, so the money position is not final.' };
  }

  // 3. Rules jo laagu hue
  const findings = [];
  const add = (code, text) => findings.push({ code, text });
  if (state.sawTimeout) {
    add('RETRIED_AFTER_TIMEOUT', 'An attempt timed out, so the gateway may have charged without telling us.');
  }
  if (gatewaysUsed.length > 1) {
    add('GATEWAY_FAILOVER', `The payment moved between gateways: ${gatewaysUsed.join(', ')}.`);
  }
  if (routing.some((r) => r.mode === 'PINNED')) {
    add('PINNED_RETRY', 'A retry was pinned to the gateway that timed out, to avoid a double charge.');
  }
  if (failureCodes.CIRCUIT_OPEN > 0) {
    add('CIRCUIT_OPEN_REJECTIONS', `A circuit breaker rejected ${plural(failureCodes.CIRCUIT_OPEN, 'attempt', 'attempts')}.`);
  }
  if (last.type === 'PaymentFailed' && lastData.attemptsExhausted) {
    add('RETRIES_EXHAUSTED', 'All attempts were used up.');
  }
  if (chargedAtGateway && !ledgerPosted) {
    add('GATEWAY_CHARGED_NOT_SETTLED', 'The gateway has a charge for this payment but the ledger has no settlement.');
  }
  if (ledgerPosted && state.status !== 'SUCCESS') {
    add('LEDGER_WITHOUT_SUCCESS', 'The ledger has a settlement but the payment is not SUCCESS.');
  }
  if (state.status === 'SUCCESS' && !ledgerPosted) {
    add('SUCCESS_WITHOUT_LEDGER', 'The payment is SUCCESS but the ledger has no settlement.');
  }
  // NAYA: replay hua ho to saaf likho, taaki kahani bhramak na lage
  if (state.replayCount > 0) {
    add(
      'REPLAYED_FROM_FAILED',
      `The payment failed, then was replayed ${plural(state.replayCount, 'time', 'times')} once the gateway recovered.`
    );
  }

  // 4. Agla kadam
  let recommendedAction;
  if (money.status === 'AT_RISK') {
    recommendedAction =
      'Run reconciliation and resolve the mismatch by hand: complete the payment or refund it at the gateway.';
  } else if (category === 'SUCCEEDED') {
    recommendedAction = 'No action needed.';
  } else if (category === 'DECLINED') {
    recommendedAction = 'Do not retry. Ask the customer to use a different payment method.';
  } else if (category === 'UNCERTAIN_TIMEOUT') {
    recommendedAction =
      'Do not retry blindly. Ask the gateway whether it charged this payment, then complete or refund it. Run reconciliation.';
  } else if (category === 'GATEWAY_UNAVAILABLE' || category === 'GATEWAY_ERRORS') {
    recommendedAction =
      'The customer was not charged. It is safe to retry once the gateway recovers; replay the job from the DLQ.';
  } else if (category === 'IN_PROGRESS') {
    recommendedAction = 'Wait: retries are still running. If it does not finish soon, check the queue and the DLQ.';
  } else {
    recommendedAction = 'Investigate manually.';
  }

  // 5. Ek line ka summary
  let summary;
  if (category === 'SUCCEEDED') {
    const done = events.find((e) => e.type === 'PaymentSucceeded');
    const d = dataOf(done);
    // NAYA: replay ke baad attempt number dobara 1 se shuru hota hai, isliye alag line
    summary = state.replayCount
      ? `Payment succeeded via gateway ${d.gateway} after being replayed ${plural(state.replayCount, 'time', 'times')} following an earlier failure.`
      : `Payment succeeded on attempt ${d.attempt} via gateway ${d.gateway}` +
        (state.retryCount ? ` after ${plural(state.retryCount, 'retry', 'retries')}.` : '.');
  } else if (category === 'IN_PROGRESS') {
    summary = causeText;
  } else {
    summary = `Payment failed after ${plural(started.length, 'attempt', 'attempts')}: ${causeText}`;
  }

  return {
    paymentId: state.paymentId,
    status: state.status,
    amount: state.amount,
    currency: state.currency,
    summary,
    cause: { category, code: causeCode, explanation: causeText },
    money,
    attempts: {
      count: started.length,
      retries: state.retryCount,
      gateways: gatewaysUsed,
      failureCodes,
    },
    routing,
    findings,
    recommendedAction,
    timeline,
  };
}

module.exports = { buildAutopsy };