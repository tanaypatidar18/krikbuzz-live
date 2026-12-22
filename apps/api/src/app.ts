import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express, type RequestHandler, type Response } from 'express';
import helmet from 'helmet';
import { API_ROUTES, type HealthResponse } from '@krikbuzz/shared';
import { createAuthRouter } from './auth/auth.routes.js';
import { AuthService } from './auth/auth.service.js';
import type { JwtConfig } from './auth/jwt.js';
import { PrismaUserRepository, type UserRepository } from './auth/repository.js';
import { getAllowedOrigins, getJwtSecret, type ApiEnv } from './config/env.js';
import { checkDatabaseHealth, getPrismaClient } from './db/prisma.js';
import { createMatchesRouter } from './matches/matches.routes.js';
import { createAuthenticateUser, requireRole } from './middleware/auth.js';
import { errorHandler } from './middleware/error-handler.js';
import { notFoundHandler } from './middleware/not-found.js';
import { PrismaSimulatorLock, type SimulatorLock } from './simulator/simulator.lock.js';
import {
  PrismaSimulatorRepository,
  type SimulatorRepository,
} from './simulator/simulator.repository.js';
import { SimulatorScheduler } from './simulator/simulator.scheduler.js';
import { SimulatorService } from './simulator/simulator.service.js';
import { createUserRouter } from './users/user.routes.js';

export interface CreateAppOptions {
  readonly userRepository?: UserRepository | undefined;
  readonly simulatorRepository?: SimulatorRepository | undefined;
  readonly simulatorLock?: SimulatorLock | undefined;
  readonly dbHealthCheck?:
    (() => Promise<'connected' | 'disconnected' | 'unconfigured'>) | undefined;
}

export interface AppBundle {
  readonly app: Express;
  readonly simulatorService: SimulatorService | null;
  readonly simulatorScheduler: SimulatorScheduler | null;
}

export function createAppBundle(env: ApiEnv, options: CreateAppOptions = {}): AppBundle {
  const app = express();
  const allowedOrigins = getAllowedOrigins(env);

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    }),
  );
  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));

  app.get(API_ROUTES.apiHealth, (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  const dbCheck = options.dbHealthCheck ?? checkDatabaseHealth;
  app.get(API_ROUTES.apiHealthDb, async (_req, res) => {
    const database = await dbCheck();
    const statusCode = database === 'connected' ? 200 : 503;
    res.status(statusCode).json({
      status: database === 'connected' ? 'ok' : 'degraded',
      database,
      timestamp: new Date().toISOString(),
    });
  });

  const sendDetailedHealth = (_req: express.Request, res: Response<HealthResponse>): void => {
    res.status(200).json({
      status: 'ok',
      service: 'api',
      timestamp: new Date().toISOString(),
    });
  };
  app.get(API_ROUTES.health, sendDetailedHealth);
  app.get(API_ROUTES.apiV1Health, sendDetailedHealth);

  let authenticateUser: RequestHandler | undefined;
  if (env.JWT_SECRET) {
    const jwtConfig: JwtConfig = {
      secret: getJwtSecret(env),
      expiresIn: env.JWT_EXPIRES_IN,
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    };

    const userRepo = options.userRepository ?? new PrismaUserRepository(getPrismaClient());
    const authService = new AuthService(userRepo, {
      jwt: jwtConfig,
      saltRounds: env.BCRYPT_SALT_ROUNDS,
    });
    authenticateUser = createAuthenticateUser(jwtConfig, env.AUTH_COOKIE_NAME);

    app.use('/api/auth', createAuthRouter(authService, env));
    app.use('/api/users', createUserRouter(authService, authenticateUser));

    app.get(API_ROUTES.admin.status, authenticateUser, requireRole('admin'), (req, res) => {
      res.status(200).json({
        status: 'ok',
        scope: 'admin',
        actorId: req.user?.id,
      });
    });
  }

  let simulatorService: SimulatorService | null = null;
  let simulatorScheduler: SimulatorScheduler | null = null;

  if (options.simulatorRepository || env.DATABASE_URL) {
    const simRepo = options.simulatorRepository ?? new PrismaSimulatorRepository(getPrismaClient());
    const simLock = options.simulatorLock ?? new PrismaSimulatorLock(getPrismaClient());
    simulatorService = new SimulatorService(simRepo, simLock);
    simulatorScheduler = new SimulatorScheduler(simulatorService);

    app.use(
      '/api/matches',
      createMatchesRouter({
        service: simulatorService,
        scheduler: simulatorScheduler,
        defaultIntervalMs: env.SIMULATOR_DEFAULT_INTERVAL_MS,
        authenticateUser,
      }),
    );
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return { app, simulatorService, simulatorScheduler };
}

export function createApp(env: ApiEnv, options: CreateAppOptions = {}): Express {
  return createAppBundle(env, options).app;
}
