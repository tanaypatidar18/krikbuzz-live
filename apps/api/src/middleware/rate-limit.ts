import { rateLimit } from 'express-rate-limit';
import type { Request, Response } from 'express';
import type { ApiErrorResponse } from '@krikbuzz/shared';

function buildRateLimitHandler(message: string) {
  return (_req: Request, res: Response<ApiErrorResponse>): void => {
    res.status(429).json({
      error: {
        code: 'RATE_LIMIT_EXCEEDED',
        message,
      },
    });
  };
}

export function createAuthRateLimiter(options: {
  readonly windowMs: number;
  readonly max: number;
  readonly message: string;
}) {
  return rateLimit({
    windowMs: options.windowMs,
    max: options.max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: buildRateLimitHandler(options.message),
  });
}
