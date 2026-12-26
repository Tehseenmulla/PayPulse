const request = require('supertest');
const app = require('../src/app');
const { resetRouter } = require('../src/modules/routing/registry');
const { resetBreakers } = require('../src/modules/circuit-breaker/registry');
const { listGateways, getGateway } = require('../src/modules/gateways/registry');

beforeEach(() => {
  resetRouter();
  resetBreakers();
  listGateways().forEach((g) => g.reset());
});

afterAll(() => {
  listGateways().forEach((g) => g.reset());
});

describe('GET /admin/routing modes', () => {
  it('shows NORMAL for every gateway by default', async () => {
    const res = await request(app).get('/admin/routing');
    expect(res.body.modes).toEqual({ A: 'NORMAL', B: 'NORMAL', C: 'NORMAL' });
  });

  it('shows a gateway mode after it was changed', async () => {
    getGateway('A').setMode('DOWN');
    const res = await request(app).get('/admin/routing');
    expect(res.body.modes).toEqual({ A: 'DOWN', B: 'NORMAL', C: 'NORMAL' });
  });
});