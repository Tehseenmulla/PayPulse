const { replayPayment } = require('./payment.replay');
const express = require('express');
const { createPayment, getPayment, getPaymentEvents } = require('./payment.service');
const { listPayments } = require('./payment.list');
const { getAutopsy } = require('../autopsy/autopsy.service');
const { ApiError } = require('../../common/errors');

const router = express.Router();

function requireMerchant(req) {
  const merchantId = req.get('X-Merchant-Id'); // abhi simple header, auth baad mein
  if (!merchantId) throw new ApiError(400, 'X-Merchant-Id header is required');
  return merchantId;
}

router.post('/', async (req, res, next) => {
  try {
    const merchantId = requireMerchant(req);
    const key = req.get('Idempotency-Key');
    if (!key) throw new ApiError(400, 'Idempotency-Key header is required');

    const result = await createPayment({ merchantId, key, body: req.body });
    if (result.replayed) res.set('Idempotent-Replay', 'true');
    res.status(result.status).json(result.body);
  } catch (err) {
    next(err);
  }
});

// Merchant ki latest payments. ?limit=N (1 se 100, default 20)
router.get('/', async (req, res, next) => {
  try {
    const merchantId = requireMerchant(req);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
    res.json(await listPayments({ merchantId, limit }));
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const merchantId = requireMerchant(req);
    res.json(await getPayment({ merchantId, paymentId: req.params.id }));
  } catch (err) {
    next(err);
  }
});
// FAILED payment ko dobara chalao (sirf jab paisa safe ho). Abhi simple header, admin auth baad mein.
router.post('/:id/replay', async (req, res, next) => {
  try {
    const merchantId = requireMerchant(req);
    res.status(202).json(await replayPayment({ merchantId, paymentId: req.params.id }));
  } catch (err) {
    next(err);
  }
});

router.get('/:id/events', async (req, res, next) => {
  try {
    const merchantId = requireMerchant(req);
    res.json(await getPaymentEvents({ merchantId, paymentId: req.params.id }));
  } catch (err) {
    next(err);
  }
});

// Payment ki rule-based autopsy: kya hua, kyun, paisa safe hai ya nahi, aur agla kadam
router.get('/:id/autopsy', async (req, res, next) => {
  try {
    const merchantId = requireMerchant(req);
    res.json(await getAutopsy({ merchantId, paymentId: req.params.id }));
  } catch (err) {
    next(err);
  }
});

module.exports = router;