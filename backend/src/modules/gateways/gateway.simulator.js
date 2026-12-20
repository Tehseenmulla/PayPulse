const { GatewayError } = require('./gateway-error');

const MODES = ['NORMAL', 'DOWN', 'TIMEOUT', 'FAIL', 'SLOW'];
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Ek nakli payment gateway. rng aur sleep bahar se de sakte ho, taaki tests tez aur pakke rahein.
function createGateway({ name, profile, rng = Math.random, sleep = defaultSleep }) {
  let mode = 'NORMAL';
  let counter = 0;
  // Gateway ka apna hisaab: kaunse payments usne sach mein process kiye (reconciliation isi se match karegi)
  const records = new Map();

  const randomBetween = (min, max) => Math.round(min + rng() * (max - min));

  function recordCharge({ paymentId, amount, currency }) {
    counter += 1;
    const rec = {
      paymentId: String(paymentId),
      gatewayRef: `${name}-${counter}`,
      amount,
      currency,
      status: 'SUCCESS',
    };
    records.set(rec.paymentId, rec);
    return rec;
  }

  const toResult = (rec, latencyMs, replayed) => ({
    gateway: name,
    gatewayRef: rec.gatewayRef,
    status: rec.status,
    amount: rec.amount,
    currency: rec.currency,
    latencyMs,
    replayed,
  });

  async function charge({ paymentId, amount, currency }) {
    const key = String(paymentId);

    // 1. Gateway down: koi jawab nahi
    if (mode === 'DOWN' || rng() < profile.downRate) {
      throw new GatewayError('GATEWAY_DOWN', `Gateway ${name} is unavailable`, { retryable: true });
    }

    // 2. Ye payment pehle process ho chuka hai: wahi result do, dobara charge nahi
    const existing = records.get(key);
    if (existing) return toResult(existing, 0, true);

    // 3. Timeout: kabhi charge ho jata hai par response kho jata hai
    if (mode === 'TIMEOUT' || rng() < profile.timeoutRate) {
      await sleep(profile.timeoutMs);
      if (rng() < profile.processedOnTimeoutRate) {
        recordCharge({ paymentId: key, amount, currency });
      }
      throw new GatewayError('GATEWAY_TIMEOUT', `Gateway ${name} timed out`, { retryable: true });
    }

    // 4. Normal ya slow response
    const latencyMs =
      mode === 'SLOW' ? profile.latencyMs[1] * 5 : randomBetween(profile.latencyMs[0], profile.latencyMs[1]);
    await sleep(latencyMs);

    // 5. Soft failure (retry karne laayak) aur decline (retry bekaar)
    if (mode === 'FAIL' || rng() < profile.failureRate) {
      throw new GatewayError('GATEWAY_FAILURE', `Gateway ${name} failed to process`, { retryable: true });
    }
    if (rng() < profile.declineRate) {
      throw new GatewayError('GATEWAY_DECLINED', `Gateway ${name} declined the payment`, {
        retryable: false,
      });
    }

    const rec = recordCharge({ paymentId: key, amount, currency });
    return toResult(rec, latencyMs, false);
  }

  return {
    name,
    charge,
    setMode(next) {
      if (!MODES.includes(next)) throw new Error(`Unknown gateway mode: ${next}`);
      mode = next;
    },
    getMode: () => mode,
    getRecords: () => [...records.values()],
    reset() {
      mode = 'NORMAL';
      records.clear();
      counter = 0;
    },
  };
}

module.exports = { createGateway, MODES };