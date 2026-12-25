const express = require('express');
const { createPayment, getPayment, getPaymentEvents } = require('./payment.service');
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

router.get('/:id', async (req, res, next) => {
  try {
    const merchantId = requireMerchant(req);
    res.json(await getPayment({ merchantId, paymentId: req.params.id }));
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