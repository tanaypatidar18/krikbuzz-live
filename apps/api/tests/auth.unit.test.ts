import { describe, expect, it } from 'vitest';
import { signAuthToken, verifyAuthToken, type JwtConfig } from '../src/auth/jwt.js';
import { hashPassword, verifyPassword } from '../src/auth/password.js';

const TEST_JWT_CONFIG: JwtConfig = {
  secret: 'unit-test-secret-key-with-at-least-32-characters',
  expiresIn: '1h',
  issuer: 'krikbuzz-live-api-test',
  audience: 'krikbuzz-live-client-test',
};

describe('Password hashing unit tests', () => {
  it('hashes passwords securely and verifies matches/mismatches', async () => {
    const plain = 'CricketPass123!';
    const hash = await hashPassword(plain, 4);

    expect(hash).not.toBe(plain);
    expect(hash).toMatch(/^\$2[aby]\$/);
    expect(await verifyPassword(plain, hash)).toBe(true);
    expect(await verifyPassword('WrongPass123!', hash)).toBe(false);
  });

  it('produces unique salts for identical passwords', async () => {
    const hashA = await hashPassword('SamePass123!', 4);
    const hashB = await hashPassword('SamePass123!', 4);
    expect(hashA).not.toBe(hashB);
  });
});

describe('JWT signing and verification unit tests', () => {
  const sampleUser = {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'fan@example.com',
    role: 'fan' as const,
  };

  it('signs and verifies valid JWT claims including issuer and audience', () => {
    const token = signAuthToken(sampleUser, TEST_JWT_CONFIG);
    const claims = verifyAuthToken(token, TEST_JWT_CONFIG);

    expect(claims.sub).toBe(sampleUser.id);
    expect(claims.email).toBe(sampleUser.email);
    expect(claims.role).toBe('fan');
    expect(claims.iss).toBe(TEST_JWT_CONFIG.issuer);
    expect(claims.aud).toBe(TEST_JWT_CONFIG.audience);
    expect(typeof claims.exp).toBe('number');
  });

  it('rejects tokens signed with a different secret', () => {
    const token = signAuthToken(sampleUser, TEST_JWT_CONFIG);
    expect(() =>
      verifyAuthToken(token, {
        ...TEST_JWT_CONFIG,
        secret: 'different-secret-key-with-at-least-32-characters',
      }),
    ).toThrow();
  });

  it('rejects tokens with mismatched issuer or audience', () => {
    const token = signAuthToken(sampleUser, TEST_JWT_CONFIG);
    expect(() =>
      verifyAuthToken(token, {
        ...TEST_JWT_CONFIG,
        issuer: 'wrong-issuer',
      }),
    ).toThrow();
    expect(() =>
      verifyAuthToken(token, {
        ...TEST_JWT_CONFIG,
        audience: 'wrong-audience',
      }),
    ).toThrow();
  });

  it('rejects expired tokens', () => {
    const expiredToken = signAuthToken(sampleUser, {
      ...TEST_JWT_CONFIG,
      expiresIn: '-1s',
    });
    expect(() => verifyAuthToken(expiredToken, TEST_JWT_CONFIG)).toThrow();
  });
});
