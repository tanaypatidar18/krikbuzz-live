import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../middleware/error-handler.js';
import { CricketProviderError, type CricketDataProvider } from './cricket-provider.types.js';

const liveMatchesQuerySchema = z.object({
  filter: z.enum(['live', 'upcoming', 'recent']).default('live'),
  format: z.enum(['all', 'T20', 'ODI', 'TEST']).default('all'),
  category: z.enum(['all', 'international', 'domestic']).default('all'),
});

function handleProviderError(error: unknown, next: (err?: unknown) => void): void {
  if (error instanceof CricketProviderError) {
    next(new AppError(error.statusCode, error.code, error.message));
    return;
  }
  next(error);
}

/**
 * Real provider-backed cricket data routes (`/api/live/*`).
 * Strictly isolated from DEMO simulator matches — NEVER returns mock or fake data.
 */
export function createLiveCricketRouter(options: {
  readonly provider: CricketDataProvider;
  readonly getLastSyncError?: () => string | null;
}): Router {
  const router = Router();
  const { provider } = options;

  router.get('/status', (_req, res) => {
    res.status(200).json({
      ...provider.getCapabilities(),
      lastSyncError: options.getLastSyncError?.() ?? null,
    });
  });

  router.get('/matches', async (req, res, next) => {
    try {
      const query = liveMatchesQuerySchema.parse(req.query);
      const capabilities = provider.getCapabilities();

      if (!capabilities.configured) {
        res.status(200).json({
          providerStatus: capabilities,
          matches: [],
          lastUpdatedAt: null,
        });
        return;
      }

      const rawMatches =
        query.filter === 'upcoming'
          ? await provider.getUpcomingMatches()
          : query.filter === 'recent'
            ? await provider.getRecentMatches()
            : await provider.getLiveMatches();

      const filtered = rawMatches.filter((m) => {
        if (query.format !== 'all' && m.format !== query.format) return false;
        if (query.category !== 'all' && m.category !== query.category) return false;
        return true;
      });

      res.status(200).json({
        providerStatus: capabilities,
        matches: filtered,
        lastUpdatedAt: new Date().toISOString(),
      });
    } catch (error) {
      handleProviderError(error, next);
    }
  });

  router.get('/matches/:id', async (req, res, next) => {
    try {
      const id = z.string().min(1).max(128).parse(req.params.id);
      const match = await provider.getMatchDetails(id);
      res.status(200).json({ match });
    } catch (error) {
      handleProviderError(error, next);
    }
  });

  router.get('/matches/:id/scorecard', async (req, res, next) => {
    try {
      const id = z.string().min(1).max(128).parse(req.params.id);
      const scorecard = await provider.getScorecard(id);
      res.status(200).json(scorecard);
    } catch (error) {
      handleProviderError(error, next);
    }
  });

  router.get('/matches/:id/balls', async (req, res, next) => {
    try {
      const id = z.string().min(1).max(128).parse(req.params.id);
      const balls = await provider.getBallByBall(id);
      res.status(200).json({ balls });
    } catch (error) {
      handleProviderError(error, next);
    }
  });

  router.get('/matches/:id/commentary', async (req, res, next) => {
    try {
      const id = z.string().min(1).max(128).parse(req.params.id);
      const commentary = await provider.getCommentary(id);
      res.status(200).json({ commentary });
    } catch (error) {
      handleProviderError(error, next);
    }
  });

  router.get('/matches/:id/playing-xi', async (req, res, next) => {
    try {
      const id = z.string().min(1).max(128).parse(req.params.id);
      const players = await provider.getPlayingXI(id);
      res.status(200).json({ players });
    } catch (error) {
      handleProviderError(error, next);
    }
  });

  router.get('/players/:playerId', async (req, res, next) => {
    try {
      const playerId = z.string().min(1).max(128).parse(req.params.playerId);
      const profile = await provider.getPlayerProfile(playerId);
      res.status(200).json({ profile });
    } catch (error) {
      handleProviderError(error, next);
    }
  });

  router.get('/players/:playerId/stats', async (req, res, next) => {
    try {
      const playerId = z.string().min(1).max(128).parse(req.params.playerId);
      const stats = await provider.getPlayerStats(playerId);
      res.status(200).json({ stats });
    } catch (error) {
      handleProviderError(error, next);
    }
  });

  router.get('/series/:seriesId', async (req, res, next) => {
    try {
      const seriesId = z.string().min(1).max(128).parse(req.params.seriesId);
      const series = await provider.getSeriesDetails(seriesId);
      res.status(200).json({ series });
    } catch (error) {
      handleProviderError(error, next);
    }
  });

  router.get('/series/:seriesId/standings', async (req, res, next) => {
    try {
      const seriesId = z.string().min(1).max(128).parse(req.params.seriesId);
      const standings = await provider.getSeriesStandings(seriesId);
      res.status(200).json({ standings });
    } catch (error) {
      handleProviderError(error, next);
    }
  });

  return router;
}
