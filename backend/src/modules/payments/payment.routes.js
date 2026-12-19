const express = require('express');
const { createPayment } = require('./payment.service');
const { ApiError } = require('../../common/errors');

const router = express.Router();

router.post('/', async (req, res, next) => {
  try {
    const merchantId = req.get('X-Merchant-Id'); // abhi simple header, auth baad mein
    const key = req.get('Idempotency-Key');
    if (!merchantId) throw new ApiError(400, 'X-Merchant-Id header is required');
    if (!key) throw new ApiError(400, 'Idempotency-Key header is required');

    const result = await createPayment({ merchantId, key, body: req.body });
    if (result.replayed) res.set('Idempotent-Replay', 'true');
    res.status(result.status).json(result.body);
  } catch (err) {
    next(err);
  }
});

module.exports = router;