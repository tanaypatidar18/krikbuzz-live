import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { askMatchRequestSchema, type CommentaryStatusSummary } from '@krikbuzz/shared';
import { requireRole } from '../middleware/auth.js';
import { AppError } from '../middleware/error-handler.js';
import { createAuthRateLimiter } from '../middleware/rate-limit.js';
import { matchIdParamSchema } from '../simulator/simulator.validation.js';
import type { AskMatchService } from './ask.service.js';
import type { CommentaryRepository } from './commentary.worker.js';
import type { InningsSummaryService } from './summary.service.js';
import type { SimulatorRepository } from '../simulator/simulator.repository.js';

const regenerateSummaryBodySchema = z.object({
  innings: z.number().int().min(1).max(2),
  force: z.boolean().optional().default(false),
});

export function createAiRouter(options: {
  readonly askService: AskMatchService;
  readonly commentaryRepo: CommentaryRepository;
  readonly summaryService: InningsSummaryService;
  readonly simulatorRepo: SimulatorRepository;
  readonly authenticateUser?: RequestHandler | undefined;
  readonly getCommentaryStatus?: (() => CommentaryStatusSummary) | undefined;
}): Router {
  const router = Router();

  // Generous rolling anti-abuse safeguard (no daily/session question quota and NOT Fan Zone's 5/10s chat limit).
  const askLimiter = createAuthRateLimiter({
    windowMs: 60_000,
    max: 60,
    message: 'Too many Ask the Match requests in a short time. Please wait a moment and try again.',
  });

  // Required exact contract: POST /api/matches/:id/ask -> { answer }
  router.post('/:id/ask', askLimiter, async (req, res, next) => {
    try {
      const { id } = matchIdParamSchema.parse(req.params);
      const parsed = askMatchRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(
          422,
          'VALIDATION_ERROR',
          'Question must be between 2 and 280 characters.',
          { details: parsed.error.flatten() },
        );
      }

      const result = await options.askService.ask(id, parsed.data.question);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  // Public ready ball-by-ball commentary
  router.get('/:id/commentary', async (req, res, next) => {
    try {
      const { id } = matchIdParamSchema.parse(req.params);
      const match = await options.simulatorRepo.findMatchByIdOrSlug(id);
      if (!match) {
        throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${id}' was not found.`);
      }
      const commentary = await options.commentaryRepo.listReadyCommentary(match.id, 100);
      const status = options.getCommentaryStatus?.();
      res.status(200).json({
        matchId: match.id,
        commentary,
        ...(status ? { status } : {}),
      });
    } catch (error) {
      next(error);
    }
  });

  // Public persisted innings summaries (strictly 3 verified highlights each)
  router.get('/:id/summary', async (req, res, next) => {
    try {
      const { id } = matchIdParamSchema.parse(req.params);
      const result = await options.summaryService.listSummaries(id);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  // Explicit admin-only summary generation / invalidation
  if (options.authenticateUser) {
    router.post(
      '/:id/summary/generate',
      options.authenticateUser,
      requireRole('admin'),
      async (req, res, next) => {
        try {
          const { id } = matchIdParamSchema.parse(req.params);
          const body = regenerateSummaryBodySchema.parse(req.body ?? {});
          const summary = await options.summaryService.generateForCompletedInnings({
            matchIdOrSlug: id,
            inningsNumber: body.innings,
            forceRegenerate: body.force,
          });
          res.status(200).json({ summary });
        } catch (error) {
          next(error);
        }
      },
    );
  }

  return router;
}
