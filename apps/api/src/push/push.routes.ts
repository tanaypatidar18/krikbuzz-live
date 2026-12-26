import { createHash, randomBytes } from 'node:crypto';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { Prisma } from '@prisma/client';
import { pushSubscribeRequestSchema, pushUnsubscribeRequestSchema } from '@krikbuzz/shared';
import { AppError } from '../middleware/error-handler.js';
import { createAuthRateLimiter } from '../middleware/rate-limit.js';
import type { SimulatorRepository } from '../simulator/simulator.repository.js';
import type { PushSubscriptionRepository } from './push.repository.js';
import type { PushNotificationService } from './push.service.js';

export const GUEST_PUSH_COOKIE_NAME = 'krikbuzz_push_guest';
const GUEST_COOKIE_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;

function hashGuestToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

function readGuestTokenHash(req: Request): string | null {
  const raw = (req.cookies as Record<string, unknown> | undefined)?.[GUEST_PUSH_COOKIE_NAME];
  if (typeof raw !== 'string' || raw.trim().length < 32) return null;
  return hashGuestToken(raw.trim());
}

function issueGuestCookie(res: Response): string {
  const rawToken = randomBytes(32).toString('base64url');
  res.cookie(GUEST_PUSH_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env['NODE_ENV'] === 'production',
    maxAge: GUEST_COOKIE_MAX_AGE_MS,
    path: '/',
  });
  return hashGuestToken(rawToken);
}

function isUserForeignKeyError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
    const fieldName = String(
      (error.meta as { field_name?: unknown } | undefined)?.field_name ?? '',
    );
    return (
      fieldName.includes('user_id') || error.message.includes('push_subscriptions_user_id_fkey')
    );
  }
  return false;
}

export function createPushRouter(options: {
  readonly repo: PushSubscriptionRepository;
  readonly service: PushNotificationService;
  readonly simulatorRepo: SimulatorRepository | null;
  readonly authenticateUser?: RequestHandler | undefined;
  readonly userExistsCheck?: ((userId: string) => Promise<boolean>) | undefined;
}): Router {
  const router = Router();

  const guestPushLimiter = createAuthRateLimiter({
    windowMs: 15 * 60_000,
    max: 30,
    message: 'Too many notification preference updates. Please try again shortly.',
  });

  // -------------------------------------------------------------------------
  // Guest Wicket Alerts routes (no account required; ownership isolated via
  // SHA-256-hashed HttpOnly random cookie token — never trusts client user IDs).
  // -------------------------------------------------------------------------
  router.get('/guest/status', async (req, res, next) => {
    try {
      const tokenHash = readGuestTokenHash(req);
      const status = await options.service.getStatusForGuest(tokenHash);
      res.status(200).json(status);
    } catch (error) {
      next(error);
    }
  });

  router.post('/guest/subscribe', guestPushLimiter, async (req, res, next) => {
    try {
      const parsed = pushSubscribeRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Invalid push subscription payload.', {
          details: parsed.error.flatten(),
        });
      }

      let resolvedMatchId: string | null = null;
      if (parsed.data.matchId && options.simulatorRepo) {
        const match = await options.simulatorRepo.findMatchByIdOrSlug(parsed.data.matchId);
        if (!match) {
          throw new AppError(
            404,
            'MATCH_NOT_FOUND',
            `Match '${parsed.data.matchId}' was not found.`,
          );
        }
        resolvedMatchId = match.id;
      }

      const existingTokenHash = readGuestTokenHash(req);
      const guestTokenHash = existingTokenHash ?? issueGuestCookie(res);

      const saved = await options.repo.upsertForGuest({
        guestTokenHash,
        matchId: resolvedMatchId,
        endpoint: parsed.data.endpoint,
        p256dh: parsed.data.keys.p256dh,
        auth: parsed.data.keys.auth,
        enabled: parsed.data.enabled,
      });

      res.status(201).json({
        subscription: {
          id: saved.id,
          matchId: saved.matchId,
          enabled: saved.enabled,
          createdAt: saved.createdAt.toISOString(),
        },
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'SUBSCRIPTION_OWNERSHIP_CONFLICT') {
        next(
          new AppError(
            403,
            'FORBIDDEN',
            'This push subscription endpoint is already registered to another session or account.',
          ),
        );
        return;
      }
      next(error);
    }
  });

  router.delete('/guest/subscribe', guestPushLimiter, async (req, res, next) => {
    try {
      const parsed = pushUnsubscribeRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Valid subscription endpoint is required.', {
          details: parsed.error.flatten(),
        });
      }

      const guestTokenHash = readGuestTokenHash(req);
      if (!guestTokenHash) {
        throw new AppError(404, 'SUBSCRIPTION_NOT_FOUND', 'Push subscription was not found.');
      }

      const outcome = await options.repo.deleteOwnedByGuest(guestTokenHash, parsed.data.endpoint);
      if (outcome === 'forbidden') {
        throw new AppError(403, 'FORBIDDEN', 'You cannot remove another session subscription.');
      }
      if (outcome === 'not_found') {
        throw new AppError(404, 'SUBSCRIPTION_NOT_FOUND', 'Push subscription was not found.');
      }

      res.status(200).json({ status: 'unsubscribed' });
    } catch (error) {
      next(error);
    }
  });

  // -------------------------------------------------------------------------
  // Authenticated user push routes (preserved unchanged for account owners).
  // Supports seamless guest -> logged-in claim when caller presents matching
  // `krikbuzz_push_guest` cookie.
  // -------------------------------------------------------------------------
  if (!options.authenticateUser) {
    router.all(['/subscribe', '/status'], (_req, _res, next) => {
      next(new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.'));
    });
    return router;
  }

  router.get('/status', options.authenticateUser, async (req, res, next) => {
    try {
      if (!req.user) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      if (options.userExistsCheck && !(await options.userExistsCheck(req.user.id))) {
        throw new AppError(
          401,
          'SESSION_INVALID',
          'Your session is no longer valid. Please log in again to enable wicket alerts.',
        );
      }
      const status = await options.service.getStatusForUser(req.user.id);
      res.status(200).json(status);
    } catch (error) {
      next(error);
    }
  });

  router.post('/subscribe', options.authenticateUser, async (req, res, next) => {
    try {
      if (!req.user) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      if (options.userExistsCheck && !(await options.userExistsCheck(req.user.id))) {
        throw new AppError(
          401,
          'SESSION_INVALID',
          'Your session is no longer valid. Please log in again to enable wicket alerts.',
        );
      }
      const parsed = pushSubscribeRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Invalid push subscription payload.', {
          details: parsed.error.flatten(),
        });
      }

      let resolvedMatchId: string | null = null;
      if (parsed.data.matchId && options.simulatorRepo) {
        const match = await options.simulatorRepo.findMatchByIdOrSlug(parsed.data.matchId);
        if (!match) {
          throw new AppError(
            404,
            'MATCH_NOT_FOUND',
            `Match '${parsed.data.matchId}' was not found.`,
          );
        }
        resolvedMatchId = match.id;
      }

      const guestTokenHash = readGuestTokenHash(req);
      const saved = await options.repo.upsertForUser({
        userId: req.user.id,
        guestTokenHash,
        matchId: resolvedMatchId,
        endpoint: parsed.data.endpoint,
        p256dh: parsed.data.keys.p256dh,
        auth: parsed.data.keys.auth,
        enabled: parsed.data.enabled,
      });

      // Clear guest cookie once claimed into the authenticated account.
      if (guestTokenHash) {
        res.clearCookie(GUEST_PUSH_COOKIE_NAME, { path: '/' });
      }

      res.status(201).json({
        subscription: {
          id: saved.id,
          matchId: saved.matchId,
          enabled: saved.enabled,
          createdAt: saved.createdAt.toISOString(),
        },
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'SUBSCRIPTION_OWNERSHIP_CONFLICT') {
        next(
          new AppError(
            403,
            'FORBIDDEN',
            'This push subscription endpoint is registered to another account.',
          ),
        );
        return;
      }
      if (isUserForeignKeyError(error)) {
        next(
          new AppError(
            401,
            'SESSION_INVALID',
            'Your session is no longer valid. Please log in again to enable wicket alerts.',
          ),
        );
        return;
      }
      next(error);
    }
  });

  router.delete('/subscribe', options.authenticateUser, async (req, res, next) => {
    try {
      if (!req.user) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const parsed = pushUnsubscribeRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Valid subscription endpoint is required.', {
          details: parsed.error.flatten(),
        });
      }

      const outcome = await options.repo.deleteOwnedByUser(req.user.id, parsed.data.endpoint);
      if (outcome === 'forbidden') {
        throw new AppError(403, 'FORBIDDEN', 'You cannot remove another user subscription.');
      }
      if (outcome === 'not_found') {
        throw new AppError(404, 'SUBSCRIPTION_NOT_FOUND', 'Push subscription was not found.');
      }

      res.status(200).json({ status: 'unsubscribed' });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
