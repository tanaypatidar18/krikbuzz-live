import { z } from 'zod';

/**
 * Browser-safe public environment variables only.
 * Secrets (JWT_SECRET, GEMINI_API_KEY, DATABASE_URL, REDIS_URL) MUST NEVER
 * be prefixed with NEXT_PUBLIC_ or imported into client components.
 */
const publicEnvSchema = z.object({
  NEXT_PUBLIC_API_BASE_URL: z.string().url().default('http://localhost:4000'),
  NEXT_PUBLIC_WS_URL: z.string().url().default('ws://localhost:4000/ws'),
});

export type PublicEnv = z.infer<typeof publicEnvSchema>;

export function getPublicEnv(): PublicEnv {
  return publicEnvSchema.parse({
    NEXT_PUBLIC_API_BASE_URL: process.env.NEXT_PUBLIC_API_BASE_URL,
    NEXT_PUBLIC_WS_URL: process.env.NEXT_PUBLIC_WS_URL,
  });
}
