import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { chatMessageRequestSchema } from '@krikbuzz/shared';
import { AppError } from '../middleware/error-handler.js';
import {
  deriveGuestDisplayName,
  deriveGuestLeaderboardId,
  issueGuestPredictionCookie,
  readGuestPredictionTokenHash,
} from '../predictions/guest-identity.js';
import { matchIdParamSchema } from '../simulator/simulator.validation.js';
import type { ChatService } from './chat.service.js';

const chatHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(128).optional(),
});

export function createChatRouter(options: {
  readonly service: ChatService;
  readonly authenticateUser?: RequestHandler | undefined;
  readonly optionalAuthenticateUser?: RequestHandler | undefined;
  readonly userExistsCheck?: ((userId: string) => Promise<boolean>) | undefined;
}): Router {
  const router = Router();
  const optionalAuth: RequestHandler =
    options.optionalAuthenticateUser ?? ((_req, _res, next) => next());

  // Public chronological chat history with stable cursor pagination
  router.get('/:id/chat', async (req, res, next) => {
    try {
      const { id } = matchIdParamSchema.parse(req.params);
      const query = chatHistoryQuerySchema.parse(req.query);
      const history = await options.service.getHistory({
        matchIdOrSlug: id,
        limit: query.limit,
        cursor: query.cursor,
      });
      res.status(200).json(history);
    } catch (error) {
      next(error);
    }
  });

  // Read-only participant identity endpoint (never mints cookies on passive GET).
  router.get('/:id/chat/me', optionalAuth, async (req, res, next) => {
    try {
      matchIdParamSchema.parse(req.params);
      const authHeader = req.headers.authorization;
      const hasExplicitBearer = typeof authHeader === 'string' && authHeader.startsWith('Bearer ');

      if (req.user) {
        const userExists = options.userExistsCheck
          ? await options.userExistsCheck(req.user.id)
          : true;
        if (userExists) {
          res.status(200).json({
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
            'Your session is no longer valid. Please log in again.',
          );
        }
      }

      const guestTokenHash = readGuestPredictionTokenHash(req);
      if (!guestTokenHash) {
        res.status(200).json({
          participantType: 'guest',
          participantId: null,
          displayName: null,
        });
        return;
      }

      res.status(200).json({
        participantType: 'guest',
        participantId: deriveGuestLeaderboardId(guestTokenHash),
        displayName: deriveGuestDisplayName(guestTokenHash),
      });
    } catch (error) {
      next(error);
    }
  });

  // Required contract: POST /api/matches/:id/chat
  // Open to both authenticated users and anonymous guests (shared HttpOnly cookie identity).
  router.post('/:id/chat', optionalAuth, async (req, res, next) => {
    try {
      const { id } = matchIdParamSchema.parse(req.params);
      const parsed = chatMessageRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(
          422,
          'VALIDATION_ERROR',
          'Message must be between 1 and 280 characters.',
          {
            details: parsed.error.flatten(),
          },
        );
      }

      const authHeader = req.headers.authorization;
      const hasExplicitBearer = typeof authHeader === 'string' && authHeader.startsWith('Bearer ');

      if (req.user) {
        const userExists = options.userExistsCheck
          ? await options.userExistsCheck(req.user.id)
          : true;
        if (userExists) {
          const result = await options.service.sendMessage({
            matchIdOrSlug: id,
            userId: req.user.id,
            text: parsed.data.text,
          });
          res.status(201).json(result);
          return;
        }
        if (hasExplicitBearer) {
          throw new AppError(
            401,
            'SESSION_INVALID',
            'Your session is no longer valid. Please log in again to chat.',
          );
        }
      }

      const existingHash = readGuestPredictionTokenHash(req);
      const guestTokenHash = existingHash ?? issueGuestPredictionCookie(res);

      const result = await options.service.sendMessage({
        matchIdOrSlug: id,
        guestTokenHash,
        text: parsed.data.text,
      });

      res.status(201).json(result);
    } catch (error) {
      if (error instanceof AppError && error.statusCode === 429) {
        const retry = (error.details as { retryAfterSeconds?: number } | undefined)
          ?.retryAfterSeconds;
        if (typeof retry === 'number') {
          res.setHeader('Retry-After', String(retry));
        }
      }
      next(error);
    }
  });

  return router;
}
