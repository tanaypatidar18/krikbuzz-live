import { config as loadDotenv } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

// Load monorepo root `.env` if present (no-op in environments where vars are injected).
const currentDir = dirname(fileURLToPath(import.meta.url));
loadDotenv({ path: resolve(currentDir, '../../../../.env') });

const emptyToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  API_BASE_URL: z.string().url().default('http://localhost:4000'),
  // Supports a single origin or comma-separated allowlist in production.
  WEB_ORIGIN: z.string().min(1).default('http://localhost:3000'),

  DATABASE_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  DIRECT_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  REDIS_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),

  JWT_SECRET: z.preprocess(emptyToUndefined, z.string().min(32).optional()),
  JWT_EXPIRES_IN: z.string().min(1).default('1d'),
  JWT_ISSUER: z.string().min(1).default('krikbuzz-live-api'),
  JWT_AUDIENCE: z.string().min(1).default('krikbuzz-live-client'),
  BCRYPT_SALT_ROUNDS: z.coerce.number().int().min(4).max(14).default(12),
  AUTH_COOKIE_NAME: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .default('krikbuzz_session'),

  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .default(15 * 60 * 1000),
  AUTH_RATE_LIMIT_MAX_LOGIN: z.coerce.number().int().min(1).default(10),
  AUTH_RATE_LIMIT_MAX_SIGNUP: z.coerce.number().int().min(1).default(5),

  GEMINI_API_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  GEMINI_MODEL: z.string().min(1).default('gemini-3.5-flash-lite'),
  AI_COMMENTARY_PROVIDER: z.enum(['gemini', 'groq']).default('gemini'),
  GROQ_API_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  GROQ_MODEL: z.preprocess(emptyToUndefined, z.string().min(1).default('openai/gpt-oss-20b')),
  VAPID_PUBLIC_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  VAPID_PRIVATE_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  VAPID_SUBJECT: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  CRICKET_PROVIDER: z.enum(['sportmonks', 'none']).default('sportmonks'),
  CRICKET_API_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  CRICKET_API_BASE_URL: z.string().url().default('https://cricket.sportmonks.com/api/v2.0'),
  CRICKET_SYNC_INTERVAL_MS: z.coerce.number().int().min(5000).max(300000).default(15000),
  SIMULATOR_DEFAULT_INTERVAL_MS: z.coerce.number().int().min(500).max(60000).default(2500),
  SIMULATOR_AUTO_START_DEMO: z.preprocess((v) => {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') {
      const lower = v.trim().toLowerCase();
      if (lower === 'true' || lower === '1') return true;
      if (lower === 'false' || lower === '0') return false;
    }
    return undefined;
  }, z.boolean().optional()),
});

export type ApiEnv = z.infer<typeof envSchema>;

let cachedEnv: ApiEnv | null = null;

export function getAllowedOrigins(env: ApiEnv): string[] {
  return env.WEB_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

export function getJwtSecret(env: ApiEnv): string {
  if (!env.JWT_SECRET) {
    throw new Error('JWT_SECRET must be configured (minimum 32 characters).');
  }
  return env.JWT_SECRET;
}

export function getEnv(source: NodeJS.ProcessEnv = process.env): ApiEnv {
  if (source === process.env && cachedEnv !== null) {
    return cachedEnv;
  }

  const normalizedSource: NodeJS.ProcessEnv =
    !emptyToUndefined(source['API_PORT']) && emptyToUndefined(source['PORT'])
      ? { ...source, API_PORT: source['PORT'] }
      : source;

  const parsed = envSchema.safeParse(normalizedSource);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid API environment configuration:\n${formatted}`);
  }

  if (source === process.env) {
    cachedEnv = parsed.data;
  }

  return parsed.data;
}
