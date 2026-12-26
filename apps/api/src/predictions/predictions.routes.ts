import { Router, type RequestHandler } from 'express';
import { submitPredictionRequestSchema } from '@krikbuzz/shared';
import { AppError } from '../middleware/error-handler.js';
import { createAuthRateLimiter } from '../middleware/rate-limit.js';
import { matchIdParamSchema } from '../simulator/simulator.validation.js';
import {
  clearGuestPredictionCookie,
  deriveGuestDisplayName,
  deriveGuestLeaderboardId,
  issueGuestPredictionCookie,
  readGuestPredictionTokenHash,
} from './guest-identity.js';
import type { PredictionsService } from './predictions.service.js';

export function createPredictionsRouter(options: {
  readonly service: PredictionsService;
  readonly authenticateUser?: RequestHandler | undefined;
  readonly optionalAuthenticateUser?: RequestHandler | undefined;
  readonly userExistsCheck?: ((userId: string) => Promise<boolean>) | undefined;
}): Router {
  const router = Router();

  const submitLimiter = createAuthRateLimiter({
    windowMs: 60_000,
    max: 30,
    message: 'Too many prediction submissions. Please wait a moment and try again.',
  });

  const guestSubmitLimiter = createAuthRateLimiter({
    windowMs: 60_000,
    max: 15,
    message: 'Too many guest prediction submissions. Please wait a moment and try again.',
  });

  const claimLimiter = createAuthRateLimiter({
    windowMs: 60_000,
    max: 10,
    message: 'Too many prediction claim requests. Please wait a moment.',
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

  const optionalAuth: RequestHandler =
    options.optionalAuthenticateUser ?? ((_req, _res, next) => next());

  // Participant's prediction history & stats (supports both authenticated users & guests)
  router.get('/:id/predictions/me', optionalAuth, async (req, res, next) => {
    try {
      const { id } = matchIdParamSchema.parse(req.params);
      const authHeader = req.headers.authorization;
      const hasExplicitBearer = typeof authHeader === 'string' && authHeader.startsWith('Bearer ');

      if (req.user) {
        const userExists = options.userExistsCheck
          ? await options.userExistsCheck(req.user.id)
          : true;
        if (userExists) {
          const data = await options.service.getUserPredictionsWithStats(id, req.user.id);
          res.status(200).json(data);
          return;
        }
        if (hasExplicitBearer) {
          throw new AppError(
            401,
            'SESSION_INVALID',
            'Your session is no longer valid. Please log in again.',
          );
        }
      }

      const guestTokenHash = readGuestPredictionTokenHash(req);
      const data = await options.service.getGuestPredictionsWithStats(id, guestTokenHash);
      res.status(200).json(data);
    } catch (error) {
      next(error);
    }
  });

  // Required contract: POST /api/matches/:id/predictions
  // Open to both authenticated users and anonymous guests (HttpOnly cookie identity).
  router.post('/:id/predictions', optionalAuth, submitLimiter, async (req, res, next) => {
    try {
      const { id } = matchIdParamSchema.parse(req.params);
      const parsed = submitPredictionRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Invalid prediction request payload.', {
          details: parsed.error.flatten(),
        });
      }

      const authHeader = req.headers.authorization;
      const hasExplicitBearer = typeof authHeader === 'string' && authHeader.startsWith('Bearer ');

      if (req.user) {
        const userExists = options.userExistsCheck
          ? await options.userExistsCheck(req.user.id)
          : true;
        if (userExists) {
          const result = await options.service.submitParticipantPrediction(
            { userId: req.user.id },
            id,
            parsed.data,
          );
          res.status(201).json({
            prediction: result.prediction,
            totalPredictions: result.totalPredictions,
            participantType: 'user',
            participantId: req.user.id,
            displayName: null,
          });
          return;
        }
        if (hasExplicitBearer) {
          throw new AppError(
            401,
            'SESSION_INVALID',
            'Your session is no longer valid. Please log in again to submit a prediction.',
          );
        }
      }

      // Guest submission path with dedicated rate limit.
      await new Promise<void>((resolve, reject) => {
        guestSubmitLimiter(req, res, (err?: unknown) => {
          if (err) reject(err);
          else if (res.headersSent) reject(new Error('RATE_LIMITED_SENT'));
          else resolve();
        });
      }).catch((err: unknown) => {
        if (err instanceof Error && err.message === 'RATE_LIMITED_SENT') {
          return 'sent';
        }
        throw err;
      });
      if (res.headersSent) return;

      const existingHash = readGuestPredictionTokenHash(req);
      const guestTokenHash = existingHash ?? issueGuestPredictionCookie(res);

      const result = await options.service.submitParticipantPrediction(
        { guestTokenHash },
        id,
        parsed.data,
      );
      res.status(201).json({
        prediction: result.prediction,
        totalPredictions: result.totalPredictions,
        participantType: 'guest',
        participantId: deriveGuestLeaderboardId(guestTokenHash),
        displayName: deriveGuestDisplayName(guestTokenHash),
      });
    } catch (error) {
      next(error);
    }
  });

  // Safe authenticated claim for guest predictions created in this browser session.
  // Never overwrites existing account predictions and never duplicates points.
  if (options.authenticateUser) {
    router.post(
      '/:id/predictions/claim',
      options.authenticateUser,
      claimLimiter,
      async (req, res, next) => {
        try {
          if (!req.user) {
            throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
          }
          if (options.userExistsCheck && !(await options.userExistsCheck(req.user.id))) {
            throw new AppError(
              401,
              'SESSION_INVALID',
              'Your session is no longer valid. Please log in again.',
            );
          }

          const { id } = matchIdParamSchema.parse(req.params);
          const guestTokenHash = readGuestPredictionTokenHash(req);
          if (!guestTokenHash) {
            res.status(200).json({ claimedCount: 0, skippedConflictCount: 0 });
            return;
          }

          const outcome = await options.service.claimGuestPredictions(
            id,
            req.user.id,
            guestTokenHash,
          );
          if (outcome.skippedConflictCount === 0) {
            clearGuestPredictionCookie(res);
          }
          res.status(200).json({
            claimedCount: outcome.claimedCount,
            skippedConflictCount: outcome.skippedConflictCount,
          });
        } catch (error) {
          next(error);
        }
      },
    );
  }

  return router;
}
