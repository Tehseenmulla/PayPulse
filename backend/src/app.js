const express = require('express');
const mongoose = require('mongoose');
const paymentRoutes = require('./modules/payments/payment.routes');
const routingRoutes = require('./modules/routing/routing.routes');

// App ko server se alag rakha hai taaki Supertest bina port kholkar test kar sake.
const app = express();
app.use(express.json());

// Health check: server aur database dono ka status
app.get('/health', (req, res) => {
  const dbConnected = mongoose.connection.readyState === 1;
  res.status(dbConnected ? 200 : 503).json({
    status: dbConnected ? 'ok' : 'degraded',
    db: dbConnected ? 'connected' : 'disconnected',
  });
});

app.use('/payments', paymentRoutes);
app.use('/admin/routing', routingRoutes); // abhi bina login ke: simulation, baad mein security

// Ek jagah error handling: ApiError ka message dikhta hai, baaki sab "Internal server error"
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Internal server error' : err.message });
});

module.exports = app;