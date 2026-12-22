import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { API_ROUTES, healthResponseSchema } from '@krikbuzz/shared';
import { createApp } from '../src/app.js';
import { getEnv } from '../src/config/env.js';

describe('API foundation health & error handling', () => {
  const app = createApp(getEnv({ NODE_ENV: 'test' }), {
    dbHealthCheck: async () => 'unconfigured',
  });

  it('responds with exact { status: "ok" } contract on /api/health', async () => {
    const response = await request(app).get(API_ROUTES.apiHealth);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('responds with database diagnostic state on /api/health/db', async () => {
    const response = await request(app).get(API_ROUTES.apiHealthDb);

    expect(response.status).toBe(503);
    expect(response.body.status).toBe('degraded');
    expect(response.body.database).toBe('unconfigured');
  });

  it('responds with a valid health payload on /health', async () => {
    const response = await request(app).get(API_ROUTES.health);

    expect(response.status).toBe(200);
    const parsed = healthResponseSchema.safeParse(response.body);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.status).toBe('ok');
      expect(parsed.data.service).toBe('api');
    }
  });

  it('responds with a valid health payload on /api/v1/health', async () => {
    const response = await request(app).get(API_ROUTES.apiV1Health);
    expect(response.status).toBe(200);
    expect(healthResponseSchema.safeParse(response.body).success).toBe(true);
  });

  it('returns centralized 404 error envelope for unknown routes', async () => {
    const response = await request(app).get('/api/does-not-exist');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Route GET /api/does-not-exist was not found.',
      },
    });
  });

  it('returns clean 400 error on malformed JSON payloads', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{bad-json');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      error: {
        code: 'INVALID_JSON',
        message: 'Malformed JSON request body.',
      },
    });
  });
});
