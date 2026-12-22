import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { API_ROUTES, authResponseSchema, userProfileResponseSchema } from '@krikbuzz/shared';
import { createApp } from '../src/app.js';
import { signAuthToken } from '../src/auth/jwt.js';
import { hashPassword } from '../src/auth/password.js';
import { getEnv } from '../src/config/env.js';
import { InMemoryUserRepository } from './helpers/in-memory-user-repo.js';

const TEST_SECRET = 'integration-test-jwt-secret-key-at-least-32-chars';

function createTestContext(overrides: Partial<NodeJS.ProcessEnv> = {}) {
  const repo = new InMemoryUserRepository();
  const env = getEnv({
    NODE_ENV: 'test',
    JWT_SECRET: TEST_SECRET,
    JWT_EXPIRES_IN: '1h',
    JWT_ISSUER: 'krikbuzz-live-api',
    JWT_AUDIENCE: 'krikbuzz-live-client',
    BCRYPT_SALT_ROUNDS: '4',
    WEB_ORIGIN: 'http://localhost:3000',
    AUTH_RATE_LIMIT_MAX_LOGIN: '20',
    AUTH_RATE_LIMIT_MAX_SIGNUP: '20',
    ...overrides,
  });

  const app = createApp(env, {
    userRepository: repo,
    dbHealthCheck: async () => 'connected',
  });

  return { app, repo, env };
}

describe('Authentication API integration tests', () => {
  it('signs up a user, hashes password, assigns fan role, sets HttpOnly cookie, and omits passwordHash', async () => {
    const { app, repo } = createTestContext();

    const response = await request(app).post(API_ROUTES.auth.signup).send({
      name: 'Demo User',
      email: '  USER@Example.COM  ',
      password: 'SecurePassword123!',
    });

    expect(response.status).toBe(201);
    const parsed = authResponseSchema.safeParse(response.body);
    expect(parsed.success).toBe(true);
    expect(response.body.user.email).toBe('user@example.com');
    expect(response.body.user.role).toBe('fan');
    expect('passwordHash' in response.body.user).toBe(false);

    const cookies = response.headers['set-cookie'];
    expect(cookies).toBeDefined();
    expect(Array.isArray(cookies) ? cookies.join(';') : String(cookies)).toContain('HttpOnly');

    const stored = await repo.findByEmail('user@example.com');
    expect(stored).not.toBeNull();
    expect(stored?.passwordHash).not.toBe('SecurePassword123!');
    expect(stored?.passwordHash).toMatch(/^\$2[aby]\$/);
  });

  it('rejects duplicate emails case-insensitively with 409', async () => {
    const { app } = createTestContext();

    await request(app).post(API_ROUTES.auth.signup).send({
      name: 'First User',
      email: 'dup@example.com',
      password: 'SecurePassword123!',
    });

    const duplicate = await request(app).post(API_ROUTES.auth.signup).send({
      name: 'Second User',
      email: 'DUP@EXAMPLE.COM',
      password: 'SecurePassword123!',
    });

    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('EMAIL_EXISTS');
  });

  it('rejects invalid email, missing fields, weak passwords, and role escalation attempts', async () => {
    const { app } = createTestContext();

    const badEmail = await request(app).post(API_ROUTES.auth.signup).send({
      name: 'Demo',
      email: 'not-an-email',
      password: 'SecurePassword123!',
    });
    expect(badEmail.status).toBe(400);
    expect(badEmail.body.error.code).toBe('VALIDATION_ERROR');

    const missing = await request(app).post(API_ROUTES.auth.signup).send({
      email: 'missing@example.com',
    });
    expect(missing.status).toBe(400);

    const weakPwd = await request(app).post(API_ROUTES.auth.signup).send({
      name: 'Demo',
      email: 'weak@example.com',
      password: 'password',
    });
    expect(weakPwd.status).toBe(400);

    const escalation = await request(app).post(API_ROUTES.auth.signup).send({
      name: 'Attacker',
      email: 'attacker@example.com',
      password: 'SecurePassword123!',
      role: 'admin',
    });
    expect(escalation.status).toBe(400);
    expect(escalation.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('logs in with valid credentials and returns generic 401 for wrong password or unknown email', async () => {
    const { app } = createTestContext();

    await request(app).post(API_ROUTES.auth.signup).send({
      name: 'Login User',
      email: 'login@example.com',
      password: 'SecurePassword123!',
    });

    const ok = await request(app).post(API_ROUTES.auth.login).send({
      email: 'LOGIN@example.com',
      password: 'SecurePassword123!',
    });
    expect(ok.status).toBe(200);
    expect(authResponseSchema.safeParse(ok.body).success).toBe(true);
    expect('passwordHash' in ok.body.user).toBe(false);

    const wrongPwd = await request(app).post(API_ROUTES.auth.login).send({
      email: 'login@example.com',
      password: 'WrongPassword123!',
    });
    const unknownEmail = await request(app).post(API_ROUTES.auth.login).send({
      email: 'nobody@example.com',
      password: 'SecurePassword123!',
    });

    expect(wrongPwd.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPwd.body).toEqual(unknownEmail.body);

    const invalid = await request(app).post(API_ROUTES.auth.login).send({
      email: 'bad',
    });
    expect(invalid.status).toBe(400);
  });

  it('supports rate limiting on login attempts', async () => {
    const { app } = createTestContext({ AUTH_RATE_LIMIT_MAX_LOGIN: '2' });

    await request(app).post(API_ROUTES.auth.login).send({
      email: 'a@example.com',
      password: 'WrongPassword123!',
    });
    await request(app).post(API_ROUTES.auth.login).send({
      email: 'a@example.com',
      password: 'WrongPassword123!',
    });
    const limited = await request(app).post(API_ROUTES.auth.login).send({
      email: 'a@example.com',
      password: 'WrongPassword123!',
    });

    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
  });

  it('clears cookie on logout', async () => {
    const { app } = createTestContext();
    const res = await request(app).post(API_ROUTES.auth.logout);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(String(res.headers['set-cookie'])).toContain('krikbuzz_session=;');
  });
});

describe('Authorization and RBAC integration tests', () => {
  it('protects /api/users/me with Bearer token and cookie auth and rejects missing/invalid/expired tokens', async () => {
    const { app, env } = createTestContext();

    const signup = await request(app).post(API_ROUTES.auth.signup).send({
      name: 'Profile Fan',
      email: 'profile@example.com',
      password: 'SecurePassword123!',
    });
    const token = signup.body.token as string;
    const cookieHeader = signup.headers['set-cookie'];
    expect(cookieHeader).toBeDefined();
    if (!cookieHeader) {
      throw new Error('Expected Set-Cookie header on signup response.');
    }

    const missing = await request(app).get(API_ROUTES.users.me);
    expect(missing.status).toBe(401);

    const invalid = await request(app)
      .get(API_ROUTES.users.me)
      .set('Authorization', 'Bearer invalid.jwt.token');
    expect(invalid.status).toBe(401);

    const expiredToken = signAuthToken(
      {
        id: signup.body.user.id as string,
        email: 'profile@example.com',
        role: 'fan',
      },
      {
        secret: TEST_SECRET,
        expiresIn: '-10s',
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
      },
    );
    const expired = await request(app)
      .get(API_ROUTES.users.me)
      .set('Authorization', `Bearer ${expiredToken}`);
    expect(expired.status).toBe(401);

    const viaBearer = await request(app)
      .get(API_ROUTES.users.me)
      .set('Authorization', `Bearer ${token}`);
    expect(viaBearer.status).toBe(200);
    expect(userProfileResponseSchema.safeParse(viaBearer.body).success).toBe(true);
    expect('passwordHash' in viaBearer.body).toBe(false);

    const viaCookie = await request(app).get(API_ROUTES.users.me).set('Cookie', cookieHeader);
    expect(viaCookie.status).toBe(200);
    expect(viaCookie.body.id).toBe(signup.body.user.id);
  });

  it('prevents a fan from accessing another user profile even if a query param is supplied', async () => {
    const { app } = createTestContext();

    const first = await request(app).post(API_ROUTES.auth.signup).send({
      name: 'User One',
      email: 'one@example.com',
      password: 'SecurePassword123!',
    });
    const second = await request(app).post(API_ROUTES.auth.signup).send({
      name: 'User Two',
      email: 'two@example.com',
      password: 'SecurePassword123!',
    });

    const res = await request(app)
      .get(`${API_ROUTES.users.me}?userId=${second.body.user.id as string}`)
      .set('Authorization', `Bearer ${first.body.token as string}`);

    expect(res.status).toBe(200);
    expect(res.body.id).toBe(first.body.user.id);
    expect(res.body.email).toBe('one@example.com');
  });

  it('enforces RBAC on /api/admin/status (fan denied, admin allowed)', async () => {
    const { app, repo } = createTestContext();

    const fanSignup = await request(app).post(API_ROUTES.auth.signup).send({
      name: 'Fan User',
      email: 'fan@example.com',
      password: 'SecurePassword123!',
    });

    const adminHash = await hashPassword('AdminPassword123!', 4);
    await repo.seedAdmin({
      name: 'Admin User',
      email: 'admin@example.com',
      passwordHash: adminHash,
      role: 'admin',
    });

    const adminLogin = await request(app).post(API_ROUTES.auth.login).send({
      email: 'admin@example.com',
      password: 'AdminPassword123!',
    });

    const unauth = await request(app).get(API_ROUTES.admin.status);
    expect(unauth.status).toBe(401);

    const fanDenied = await request(app)
      .get(API_ROUTES.admin.status)
      .set('Authorization', `Bearer ${fanSignup.body.token as string}`);
    expect(fanDenied.status).toBe(403);
    expect(fanDenied.body.error.code).toBe('FORBIDDEN');

    const adminAllowed = await request(app)
      .get(API_ROUTES.admin.status)
      .set('Authorization', `Bearer ${adminLogin.body.token as string}`);
    expect(adminAllowed.status).toBe(200);
    expect(adminAllowed.body.scope).toBe('admin');
  });

  it('applies strict CORS allowlist headers for allowed vs disallowed origins', async () => {
    const { app } = createTestContext();

    const allowed = await request(app)
      .get(API_ROUTES.apiHealth)
      .set('Origin', 'http://localhost:3000');
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3000');

    const disallowed = await request(app)
      .get(API_ROUTES.apiHealth)
      .set('Origin', 'https://evil.example.com');
    expect(disallowed.headers['access-control-allow-origin']).toBeUndefined();
  });
});
