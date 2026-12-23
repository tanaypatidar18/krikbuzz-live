import { Router, type RequestHandler } from 'express';
import { submitPredictionRequestSchema } from '@krikbuzz/shared';
import { AppError } from '../middleware/error-handler.js';
import { createAuthRateLimiter } from '../middleware/rate-limit.js';
import { matchIdParamSchema } from '../simulator/simulator.validation.js';
import type { PredictionsService } from './predictions.service.js';

export function createPredictionsRouter(options: {
  readonly service: PredictionsService;
  readonly authenticateUser?: RequestHandler | undefined;
}): Router {
  const router = Router();

  const submitLimiter = createAuthRateLimiter({
    windowMs: 60_000,
    max: 30,
    message: 'Too many prediction submissions. Please wait a moment and try again.',
  });

  // Public authoritative leaderboard: GET /api/matches/:id/leaderboard
  router.get('/:id/leaderboard', async (req, res, next) => {
    try {
      const { id } = matchIdParamSchema.parse(req.params);
      const leaderboard = await options.service.getLeaderboard(id);
      res.status(200).json(leaderboard);
    } catch (error) {
      next(error);
    }
  });

  // Public aggregate over results + server-authoritative target over context
  router.get('/:id/predictions/results', async (req, res, next) => {
    try {
      const { id } = matchIdParamSchema.parse(req.params);
      const results = await options.service.getMatchResultsAndContext(id);
      res.status(200).json(results);
    } catch (error) {
      next(error);
    }
  });

  if (options.authenticateUser) {
    // Authenticated user's prediction history & stats
    router.get('/:id/predictions/me', options.authenticateUser, async (req, res, next) => {
      try {
        if (!req.user) {
          throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
        }
        const { id } = matchIdParamSchema.parse(req.params);
        const data = await options.service.getUserPredictionsWithStats(id, req.user.id);
        res.status(200).json(data);
      } catch (error) {
        next(error);
      }
    });

    // Required contract: POST /api/matches/:id/predictions
    router.post(
      '/:id/predictions',
      options.authenticateUser,
      submitLimiter,
      async (req, res, next) => {
        try {
          if (!req.user) {
            throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
          }
          const { id } = matchIdParamSchema.parse(req.params);
          const parsed = submitPredictionRequestSchema.safeParse(req.body);
          if (!parsed.success) {
            throw new AppError(422, 'VALIDATION_ERROR', 'Invalid prediction request payload.', {
              details: parsed.error.flatten(),
            });
          }

          const result = await options.service.submitPrediction(req.user.id, id, parsed.data);
          res.status(201).json({
            prediction: result.prediction,
            totalPredictions: result.totalPredictions,
          });
        } catch (error) {
          next(error);
        }
      },
    );
  } else {
    // If JWT is disabled in a minimal instance, still respond 401 cleanly on protected prediction routes.
    router.post('/:id/predictions', (_req, _res, next) => {
      next(new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.'));
    });
    router.get('/:id/predictions/me', (_req, _res, next) => {
      next(new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.'));
    });
  }

  return router;
}
