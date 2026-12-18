require('dotenv').config();
const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../src/app');

// Tests ke liye alag database (paypulse_test), taaki asli data na bigde.
beforeAll(async () => {
  const uri = process.env.MONGO_URI.replace('/paypulse?', '/paypulse_test?');
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
  } catch (err) {
    console.log('CONNECT ERROR:', err.message);
    throw err;
  }
}, 15000);

afterAll(async () => {
  await mongoose.disconnect();
});

describe('GET /health', () => {
  it('returns 200 when server and database are up', async () => {
    const res = await request(app).get('/health');
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: 'connected' });
  });
});