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

describe('GET /admin/routing', () => {
  it('shows router stats, breaker states and recent decisions', async () => {
    const res = await request(app).get('/admin/routing');
    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.body.gateways)).toEqual(['A', 'B', 'C']);
    expect(res.body.gateways.A).toMatchObject({ samples: 0, circuit: 'CLOSED' });
    expect(res.body.breakers.map((b) => b.name)).toEqual(['A', 'B', 'C']);
    expect(res.body.decisions).toEqual([]);
  });
});

describe('POST /admin/routing/gateways/:name/mode', () => {
  it('changes the mode of a gateway', async () => {
    const res = await request(app)
      .post('/admin/routing/gateways/A/mode')
      .send({ mode: 'DOWN' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ gateway: 'A', mode: 'DOWN' });
    expect(getGateway('A').getMode()).toBe('DOWN');
  });

  it('returns 404 for an unknown gateway', async () => {
    const res = await request(app).post('/admin/routing/gateways/Z/mode').send({ mode: 'DOWN' });
    expect(res.statusCode).toBe(404);
  });

  it('returns 400 for an invalid mode', async () => {
    const res = await request(app).post('/admin/routing/gateways/A/mode').send({ mode: 'EXPLODE' });
    expect(res.statusCode).toBe(400);
    expect(getGateway('A').getMode()).toBe('NORMAL');
  });
});