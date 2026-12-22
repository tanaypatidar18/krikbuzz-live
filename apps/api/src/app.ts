import cors from 'cors';
import express, { type Express, type Response } from 'express';
import helmet from 'helmet';
import { API_ROUTES, type HealthResponse } from '@krikbuzz/shared';
import type { ApiEnv } from './config/env.js';
import { errorHandler } from './middleware/error-handler.js';
import { notFoundHandler } from './middleware/not-found.js';

export function createApp(env: ApiEnv): Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(
    cors({
      origin: env.WEB_ORIGIN,
      credentials: true,
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  const sendHealth = (_req: express.Request, res: Response<HealthResponse>): void => {
    res.status(200).json({
      status: 'ok',
      service: 'api',
      timestamp: new Date().toISOString(),
    });
  };

  app.get(API_ROUTES.health, sendHealth);
  app.get(API_ROUTES.apiHealth, sendHealth);

  // Domain routers (auth, matches, balls, simulator, predictions, leaderboard,
  // chat, ai) will be mounted here in Phases 2+.

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
