import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { chatMessageRequestSchema } from '@krikbuzz/shared';
import { AppError } from '../middleware/error-handler.js';
import { matchIdParamSchema } from '../simulator/simulator.validation.js';
import type { ChatService } from './chat.service.js';

const chatHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(128).optional(),
});

export function createChatRouter(options: {
  readonly service: ChatService;
  readonly authenticateUser?: RequestHandler | undefined;
}): Router {
  const router = Router();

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

  if (options.authenticateUser) {
    // Required contract: POST /api/matches/:id/chat
    router.post('/:id/chat', options.authenticateUser, async (req, res, next) => {
      try {
        if (!req.user) {
          throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
        }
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

        const result = await options.service.sendMessage({
          matchIdOrSlug: id,
          userId: req.user.id,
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
  } else {
    router.post('/:id/chat', (_req, _res, next) => {
      next(new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.'));
    });
  }

  return router;
}
