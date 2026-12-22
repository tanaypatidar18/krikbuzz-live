import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { API_ROUTES, healthResponseSchema } from '@krikbuzz/shared';
import { createApp } from '../src/app.js';
import { getEnv } from '../src/config/env.js';

describe('API foundation health & error handling', () => {
  const app = createApp(getEnv({ NODE_ENV: 'test' }));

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
    const response = await request(app).get(API_ROUTES.apiHealth);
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
});
