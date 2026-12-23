import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express, type RequestHandler, type Response } from 'express';
import helmet from 'helmet';
import { API_ROUTES, type HealthResponse } from '@krikbuzz/shared';
import { createAuthRouter } from './auth/auth.routes.js';
import { AuthService } from './auth/auth.service.js';
import type { JwtConfig } from './auth/jwt.js';
import { PrismaUserRepository, type UserRepository } from './auth/repository.js';
import {
  FailClosedModerationProvider,
  GeminiModerationProvider,
  isConfiguredGeminiKey,
  type ChatModerationProvider,
} from './chat/chat.moderation.js';
import {
  InMemoryChatRateLimiter,
  RedisChatRateLimiter,
  type ChatRateLimiter,
} from './chat/chat.rate-limiter.js';
import { PrismaChatRepository, type ChatRepository } from './chat/chat.repository.js';
import { createChatRouter } from './chat/chat.routes.js';
import { ChatService } from './chat/chat.service.js';
import { getAllowedOrigins, getJwtSecret, type ApiEnv } from './config/env.js';
import { checkDatabaseHealth, getPrismaClient } from './db/prisma.js';
import { createMatchesRouter } from './matches/matches.routes.js';
import { createAuthenticateUser, requireRole } from './middleware/auth.js';
import { errorHandler } from './middleware/error-handler.js';
import { notFoundHandler } from './middleware/not-found.js';
import {
  PrismaPredictionsRepository,
  type PredictionsRepository,
} from './predictions/predictions.repository.js';
import { createPredictionsRouter } from './predictions/predictions.routes.js';
import { PredictionsService } from './predictions/predictions.service.js';
import { OutboxPublisher } from './realtime/outbox.publisher.js';
import { PrismaOutboxRepository, type OutboxRepository } from './realtime/outbox.repository.js';
import {
  InMemoryEventBus,
  isConfiguredRedisUrl,
  RedisEventBus,
  type RealtimeEventBus,
} from './realtime/realtime.bus.js';
import { RealtimeMetrics } from './realtime/realtime.metrics.js';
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
  readonly predictionsRepository?: PredictionsRepository | undefined;
  readonly chatRepository?: ChatRepository | undefined;
  readonly chatRateLimiter?: ChatRateLimiter | undefined;
  readonly chatModerationProvider?: ChatModerationProvider | undefined;
  readonly outboxRepository?: OutboxRepository | undefined;
  readonly eventBus?: RealtimeEventBus | undefined;
  readonly realtimeMetrics?: RealtimeMetrics | undefined;
  readonly outboxPollIntervalMs?: number | undefined;
  readonly dbHealthCheck?:
    (() => Promise<'connected' | 'disconnected' | 'unconfigured'>) | undefined;
}

export interface AppBundle {
  readonly app: Express;
  readonly simulatorRepository: SimulatorRepository | null;
  readonly simulatorService: SimulatorService | null;
  readonly simulatorScheduler: SimulatorScheduler | null;
  readonly predictionsService: PredictionsService | null;
  readonly chatService: ChatService | null;
  readonly chatRateLimiter: ChatRateLimiter | null;
  readonly outboxPublisher: OutboxPublisher | null;
  readonly eventBus: RealtimeEventBus;
  readonly realtimeMetrics: RealtimeMetrics;
}

export function createAppBundle(env: ApiEnv, options: CreateAppOptions = {}): AppBundle {
  const app = express();
  const allowedOrigins = getAllowedOrigins(env);
  const realtimeMetrics = options.realtimeMetrics ?? new RealtimeMetrics();
  const eventBus =
    options.eventBus ??
    (isConfiguredRedisUrl(env.REDIS_URL)
      ? new RedisEventBus(env.REDIS_URL, realtimeMetrics)
      : new InMemoryEventBus());
  realtimeMetrics.redisStatus = eventBus.status;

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

  app.get(API_ROUTES.apiHealthRealtime, (_req, res) => {
    realtimeMetrics.redisStatus = eventBus.status;
    res.status(200).json({
      status: 'ok',
      bus: eventBus.kind,
      metrics: realtimeMetrics.snapshot(),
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

  let simulatorRepository: SimulatorRepository | null = null;
  let simulatorService: SimulatorService | null = null;
  let simulatorScheduler: SimulatorScheduler | null = null;
  let predictionsService: PredictionsService | null = null;
  let chatService: ChatService | null = null;
  let chatRateLimiter: ChatRateLimiter | null = null;
  let outboxPublisher: OutboxPublisher | null = null;

  if (options.simulatorRepository || env.DATABASE_URL) {
    simulatorRepository =
      options.simulatorRepository ?? new PrismaSimulatorRepository(getPrismaClient());
    const simLock = options.simulatorLock ?? new PrismaSimulatorLock(getPrismaClient());
    const outboxRepo =
      options.outboxRepository ??
      (env.DATABASE_URL && !options.simulatorRepository
        ? new PrismaOutboxRepository(getPrismaClient())
        : null);

    if (outboxRepo) {
      outboxPublisher = new OutboxPublisher(outboxRepo, eventBus, {
        metrics: realtimeMetrics,
        pollIntervalMs: options.outboxPollIntervalMs ?? 250,
      });
    }

    const predictionsRepo =
      options.predictionsRepository ??
      (env.DATABASE_URL && !options.simulatorRepository
        ? new PrismaPredictionsRepository(getPrismaClient())
        : null);

    if (predictionsRepo) {
      predictionsService = new PredictionsService(
        predictionsRepo,
        simulatorRepository,
        eventBus,
        () => {
          if (outboxPublisher) {
            void outboxPublisher.flush();
          }
        },
      );
    }

    simulatorService = new SimulatorService(
      simulatorRepository,
      simLock,
      undefined,
      (deliveries) => {
        // Trigger immediate post-commit outbox flush for low broadcast latency.
        if (outboxPublisher) {
          void outboxPublisher.flush();
        }
        // Automatically score any completed over predictions after delivery commit.
        const matchId = deliveries[0]?.matchId;
        if (predictionsService && matchId) {
          void predictionsService.scorePendingCompletedOvers(matchId).catch((error: unknown) => {
            console.warn(
              '[predictions] Post-delivery scoring error:',
              error instanceof Error ? error.message : 'Unknown error',
            );
          });
        }
      },
    );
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

    if (predictionsService) {
      app.use(
        '/api/matches',
        createPredictionsRouter({
          service: predictionsService,
          authenticateUser,
        }),
      );
    }

    const chatRepo =
      options.chatRepository ??
      (env.DATABASE_URL && !options.simulatorRepository
        ? new PrismaChatRepository(getPrismaClient())
        : null);

    if (chatRepo) {
      chatRateLimiter =
        options.chatRateLimiter ??
        (isConfiguredRedisUrl(env.REDIS_URL)
          ? new RedisChatRateLimiter(env.REDIS_URL)
          : new InMemoryChatRateLimiter());

      const moderationProvider =
        options.chatModerationProvider ??
        (isConfiguredGeminiKey(env.GEMINI_API_KEY)
          ? new GeminiModerationProvider({
              apiKey: env.GEMINI_API_KEY,
              model: env.GEMINI_MODEL,
            })
          : new FailClosedModerationProvider());

      chatService = new ChatService(
        chatRepo,
        simulatorRepository,
        chatRateLimiter,
        moderationProvider,
        eventBus,
      );

      app.use(
        '/api/matches',
        createChatRouter({
          service: chatService,
          authenticateUser,
        }),
      );
    }
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return {
    app,
    simulatorRepository,
    simulatorService,
    simulatorScheduler,
    predictionsService,
    chatService,
    chatRateLimiter,
    outboxPublisher,
    eventBus,
    realtimeMetrics,
  };
}

export function createApp(env: ApiEnv, options: CreateAppOptions = {}): Express {
  return createAppBundle(env, options).app;
}
