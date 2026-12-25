const express = require('express');
const { getRouter } = require('./registry');
const { breakerSnapshots } = require('../circuit-breaker/registry');
const { getGateway } = require('../gateways/registry');
const { ApiError } = require('../../common/errors');

const routes = express.Router();

// Router ke stats, breakers ki state aur pichhle 20 faisle
routes.get('/', (req, res) => {
  const router = getRouter();
  res.json({
    gateways: router.stats(),
    breakers: breakerSnapshots(),
    decisions: router.getDecisions().slice(-20),
  });
});

// Failure Lab ka pehla hissa: kisi gateway ko DOWN, TIMEOUT, FAIL, SLOW ya NORMAL banao
routes.post('/gateways/:name/mode', (req, res, next) => {
  try {
    let gateway;
    try {
      gateway = getGateway(req.params.name);
    } catch (err) {
      throw new ApiError(404, 'Unknown gateway');
    }
    try {
      gateway.setMode(req.body && req.body.mode);
    } catch (err) {
      throw new ApiError(400, err.message);
    }
    res.json({ gateway: gateway.name, mode: gateway.getMode() });
  } catch (err) {
    next(err);
  }
});

module.exports = routes;