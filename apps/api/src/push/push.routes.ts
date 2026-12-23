import { Router, type RequestHandler } from 'express';
import { pushSubscribeRequestSchema, pushUnsubscribeRequestSchema } from '@krikbuzz/shared';
import { AppError } from '../middleware/error-handler.js';
import type { SimulatorRepository } from '../simulator/simulator.repository.js';
import type { PushSubscriptionRepository } from './push.repository.js';
import type { PushNotificationService } from './push.service.js';

export function createPushRouter(options: {
  readonly repo: PushSubscriptionRepository;
  readonly service: PushNotificationService;
  readonly simulatorRepo: SimulatorRepository | null;
  readonly authenticateUser?: RequestHandler | undefined;
}): Router {
  const router = Router();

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

      const saved = await options.repo.upsertForUser({
        userId: req.user.id,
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
            'This push subscription endpoint is registered to another account.',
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
