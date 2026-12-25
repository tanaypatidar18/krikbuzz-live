import { Router, type RequestHandler } from 'express';
import { requireRole } from '../middleware/auth.js';
import type { SimulatorScheduler } from '../simulator/simulator.scheduler.js';
import type { SimulatorService } from '../simulator/simulator.service.js';
import {
  ballsQuerySchema,
  matchIdParamSchema,
  simulateRequestSchema,
} from '../simulator/simulator.validation.js';

export function createMatchesRouter(options: {
  readonly service: SimulatorService;
  readonly scheduler: SimulatorScheduler;
  readonly defaultIntervalMs: number;
  readonly authenticateUser?: RequestHandler | undefined;
}): Router {
  const router = Router();

  router.get('/', async (_req, res, next) => {
    try {
      const matches = await options.service.listMatches();
      res.status(200).json({ matches });
    } catch (error) {
      next(error);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const { id } = matchIdParamSchema.parse(req.params);
      const match = await options.service.getMatchScoreboard(id);
      res.status(200).json({ match });
    } catch (error) {
      next(error);
    }
  });

  // Required contract: GET /api/matches/:id/balls?since=<seq> -> { balls: [...] }
  router.get('/:id/balls', async (req, res, next) => {
    try {
      const { id } = matchIdParamSchema.parse(req.params);
      const { since } = ballsQuerySchema.parse(req.query);
      const balls = await options.service.getBallsSince(id, since);
      res.status(200).json({ balls });
    } catch (error) {
      next(error);
    }
  });

  // Admin-only simulation endpoint: POST /api/matches/:id/simulate
  if (options.authenticateUser) {
    router.post(
      '/:id/simulate',
      options.authenticateUser,
      requireRole('admin'),
      async (req, res, next) => {
        try {
          const { id } = matchIdParamSchema.parse(req.params);
          const payload = simulateRequestSchema.parse(req.body ?? {});

          if (payload.action === 'pause') {
            options.scheduler.stop(id);
            const match = await options.service.pauseMatch(id);
            options.scheduler.stop(match.id);
            res.status(200).json({ status: 'paused', match });
            return;
          }

          if (payload.action === 'reset') {
            options.scheduler.stop(id);
            const match = await options.service.resetMatch(id, payload.confirmReset === true);
            options.scheduler.stop(match.id);
            res.status(200).json({ status: 'reset', match });
            return;
          }

          if (payload.action === 'start') {
            const match = await options.service.getMatchScoreboard(id);
            const intervalMs = payload.intervalMs ?? options.defaultIntervalMs;
            const started = options.scheduler.start(match.id, intervalMs, {
              loopOnComplete: match.slug === 'demo',
            });
            res.status(200).json({
              status: started ? 'started' : 'already_running',
              intervalMs,
              match,
            });
            return;
          }

          const step = await options.service.stepMatch(id, {
            count: payload.count,
            seed: payload.seed,
          });
          res.status(200).json(step);
        } catch (error) {
          next(error);
        }
      },
    );
  }

  return router;
}
