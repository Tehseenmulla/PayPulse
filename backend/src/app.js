const express = require('express');
const mongoose = require('mongoose');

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

module.exports = app;