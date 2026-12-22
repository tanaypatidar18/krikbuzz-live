import { z } from 'zod';

const MATCH_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const NON_NEGATIVE_INT_PATTERN = /^\d+$/;

export const wsQuerySchema = z.object({
  matchId: z
    .string()
    .trim()
    .min(1, 'matchId is required.')
    .regex(MATCH_ID_PATTERN, 'Invalid matchId format.'),
  since: z
    .string()
    .optional()
    .transform((raw, ctx) => {
      if (raw === undefined || raw === '') return 0;
      if (!NON_NEGATIVE_INT_PATTERN.test(raw)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'since must be a non-negative safe integer.',
        });
        return z.NEVER;
      }
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'since must be a non-negative safe integer.',
        });
        return z.NEVER;
      }
      return parsed;
    }),
});

export type WsQueryParams = z.infer<typeof wsQuerySchema>;

export function parseWsUpgradeQuery(rawUrl: string): WsQueryParams | null {
  try {
    const url = new URL(rawUrl, 'http://localhost');
    if (url.pathname !== '/ws') {
      return null;
    }
    const parsed = wsQuerySchema.safeParse({
      matchId: url.searchParams.get('matchId') ?? '',
      since: url.searchParams.get('since') ?? undefined,
    });
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function isOriginAllowed(
  origin: string | undefined,
  allowedOrigins: readonly string[],
): boolean {
  // Non-browser clients (CLI/load test/server-to-server) omit Origin header.
  if (!origin) return true;
  return allowedOrigins.includes(origin);
}
