import { randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express, type RequestHandler, type Response } from 'express';
import helmet from 'helmet';
import { API_ROUTES, type HealthResponse } from '@krikbuzz/shared';
import { createAiRouter } from './ai/ai.routes.js';
import { AskMatchService } from './ai/ask.service.js';
import { createCommentaryProvider, type CommentaryProvider } from './ai/commentary.provider.js';
import {
  CommentaryWorker,
  PrismaCommentaryRepository,
  type CommentaryRepository,
} from './ai/commentary.worker.js';
import { GeminiClient, isConfiguredGeminiKey } from './ai/gemini.client.js';
import {
  InningsSummaryService,
  PrismaInningsSummaryRepository,
  type InningsSummaryRepository,
} from './ai/summary.service.js';
import { createAuthRouter } from './auth/auth.routes.js';
import { AuthService } from './auth/auth.service.js';
import type { JwtConfig } from './auth/jwt.js';
import { PrismaUserRepository, type UserRepository } from './auth/repository.js';
import {
  GeminiModerationProvider,
  LayeredModerationProvider,
  LocalFallbackModerationProvider,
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
import {
  createAuthenticateUser,
  createOptionalAuthenticateUser,
  requireRole,
} from './middleware/auth.js';
import { errorHandler } from './middleware/error-handler.js';
import { notFoundHandler } from './middleware/not-found.js';
import {
  PrismaPredictionsRepository,
  type PredictionsRepository,
} from './predictions/predictions.repository.js';
import { createPredictionsRouter } from './predictions/predictions.routes.js';
import { PredictionsService } from './predictions/predictions.service.js';
import {
  isConfiguredCricketApiKey,
  type CricketDataProvider,
} from './providers/cricket-provider.types.js';
import { createLiveCricketRouter } from './providers/live-cricket.routes.js';
import { RealMatchSyncService } from './providers/real-match-sync.service.js';
import { SportmonksCricketProvider } from './providers/sportmonks.provider.js';
import { UnconfiguredCricketProvider } from './providers/unconfigured.provider.js';
import { PrismaPushJobRepository, type PushJobRepository } from './push/push.job.repository.js';
import {
  PrismaPushSubscriptionRepository,
  type PushSubscriptionRepository,
} from './push/push.repository.js';
import { createPushRouter } from './push/push.routes.js';
import {
  isConfiguredVapid,
  PushNotificationService,
  WebPushSender,
  type PushSender,
} from './push/push.service.js';
import { OutboxPublisher } from './realtime/outbox.publisher.js';
import { PrismaOutboxRepository, type OutboxRepository } from './realtime/outbox.repository.js';
import {
  InMemoryEventBus,
  isConfiguredRedisUrl,
  RedisEventBus,
  toBallBroadcastEvent,
  type RealtimeEventBus,
} from './realtime/realtime.bus.js';
import { RealtimeMetrics } from './realtime/realtime.metrics.js';
import {
  InMemoryMatchViewerPresence,
  RedisMatchViewerPresence,
  type MatchViewerPresence,
} from './realtime/viewer-presence.js';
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
  readonly geminiClient?: GeminiClient | undefined;
  readonly commentaryProvider?: CommentaryProvider | undefined;
  readonly commentaryRepository?: CommentaryRepository | undefined;
  readonly summaryRepository?: InningsSummaryRepository | undefined;
  readonly pushRepository?: PushSubscriptionRepository | undefined;
  readonly pushJobRepository?: PushJobRepository | undefined;
  readonly pushSender?: PushSender | undefined;
  readonly cricketProvider?: CricketDataProvider | undefined;
  readonly outboxRepository?: OutboxRepository | undefined;
  readonly eventBus?: RealtimeEventBus | undefined;
  readonly realtimeMetrics?: RealtimeMetrics | undefined;
  readonly viewerPresence?: MatchViewerPresence | undefined;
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
  readonly commentaryWorker: CommentaryWorker | null;
  readonly summaryService: InningsSummaryService | null;
  readonly pushService: PushNotificationService | null;
  readonly realMatchSyncService: RealMatchSyncService | null;
  readonly cricketProvider: CricketDataProvider;
  readonly outboxPublisher: OutboxPublisher | null;
  readonly eventBus: RealtimeEventBus;
  readonly realtimeMetrics: RealtimeMetrics;
  readonly viewerPresence: MatchViewerPresence;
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
  const viewerPresence: MatchViewerPresence =
    options.viewerPresence ??
    (eventBus instanceof RedisEventBus
      ? new RedisMatchViewerPresence(
          () => eventBus.getCommandClient(),
          `api-${randomUUID().slice(0, 8)}`,
        )
      : new InMemoryMatchViewerPresence());

  app.disable('x-powered-by');
  // Trust the first reverse-proxy hop (e.g., Render) so client IP rate limiting reads X-Forwarded-For accurately.
  app.set('trust proxy', 1);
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
  let optionalAuthenticateUser: RequestHandler | undefined;
  let userRepo: UserRepository | null = null;
  if (env.JWT_SECRET) {
    const jwtConfig: JwtConfig = {
      secret: getJwtSecret(env),
      expiresIn: env.JWT_EXPIRES_IN,
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    };

    userRepo = options.userRepository ?? new PrismaUserRepository(getPrismaClient());
    const authService = new AuthService(userRepo, {
      jwt: jwtConfig,
      saltRounds: env.BCRYPT_SALT_ROUNDS,
    });
    authenticateUser = createAuthenticateUser(jwtConfig, env.AUTH_COOKIE_NAME);
    optionalAuthenticateUser = createOptionalAuthenticateUser(jwtConfig, env.AUTH_COOKIE_NAME);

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
  let commentaryWorker: CommentaryWorker | null = null;
  let summaryService: InningsSummaryService | null = null;
  let pushService: PushNotificationService | null = null;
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
        pollIntervalMs: options.outboxPollIntervalMs ?? 5_000,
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

    const geminiClient =
      options.geminiClient ??
      (isConfiguredGeminiKey(env.GEMINI_API_KEY)
        ? new GeminiClient({
            apiKey: env.GEMINI_API_KEY,
            model: env.GEMINI_MODEL,
          })
        : null);

    const commentaryRepo =
      options.commentaryRepository ??
      (env.DATABASE_URL && !options.simulatorRepository
        ? new PrismaCommentaryRepository(getPrismaClient())
        : null);

    const summaryRepo =
      options.summaryRepository ??
      (env.DATABASE_URL && !options.simulatorRepository
        ? new PrismaInningsSummaryRepository(getPrismaClient())
        : null);

    if (commentaryRepo) {
      const commentaryProvider =
        options.commentaryProvider ?? createCommentaryProvider(env, geminiClient);
      const enableViewerGating =
        Boolean(options.viewerPresence) ||
        Boolean(env.DATABASE_URL && !options.simulatorRepository);
      commentaryWorker = new CommentaryWorker(commentaryRepo, commentaryProvider, eventBus, {
        primaryProvider: env.AI_COMMENTARY_PROVIDER,
        pollIntervalMs: 10_000,
        ...(enableViewerGating ? { viewerPresence } : {}),
      });
    }

    if (summaryRepo) {
      summaryService = new InningsSummaryService(summaryRepo, simulatorRepository, geminiClient);
    }

    const pushRepo =
      options.pushRepository ??
      (env.DATABASE_URL && !options.simulatorRepository
        ? new PrismaPushSubscriptionRepository(getPrismaClient())
        : null);

    const pushJobRepo =
      options.pushJobRepository ??
      (env.DATABASE_URL && !options.simulatorRepository
        ? new PrismaPushJobRepository(getPrismaClient())
        : null);

    if (pushRepo && pushJobRepo) {
      const vapid = isConfiguredVapid(env);
      const sender = options.pushSender ?? (vapid ? new WebPushSender(vapid) : null);
      pushService = new PushNotificationService(pushRepo, pushJobRepo, vapid, sender, {
        pollIntervalMs: 10_000,
      });
      app.use(
        '/api/push',
        createPushRouter({
          repo: pushRepo,
          service: pushService,
          simulatorRepo: simulatorRepository,
          authenticateUser,
          ...(userRepo
            ? {
                userExistsCheck: async (userId: string) =>
                  Boolean(await userRepo?.findById(userId)),
              }
            : {}),
        }),
      );
    }

    simulatorService = new SimulatorService(
      simulatorRepository,
      simLock,
      undefined,
      (deliveries, meta) => {
        // Trigger low-latency post-commit Redis publish when outbox row is already committed.
        const firstBall = deliveries[0];
        if (outboxPublisher) {
          if (firstBall && meta?.outboxId && meta.inningsNumber !== undefined) {
            const payload = toBallBroadcastEvent(firstBall, {
              inningsNumber: meta.inningsNumber,
              matchSlug: meta.matchSlug ?? null,
            });
            void outboxPublisher.publishCommittedNow(meta.outboxId, firstBall.matchId, payload);
          } else {
            void outboxPublisher.flush();
          }
        }
        // Automatically score completed over predictions only when an over completes (legal ball 6).
        const overCompleted = Boolean(
          firstBall && firstBall.isLegal && firstBall.ballNumber === 6,
        );
        if (predictionsService && firstBall && (overCompleted || firstBall.isWicket)) {
          // Slight stagger keeps post-over scoring off the critical path of the next delivery tick.
          const matchIdForScore = firstBall.matchId;
          const timer = setTimeout(() => {
            void predictionsService
              ?.scorePendingCompletedOvers(matchIdForScore)
              .catch((error: unknown) => {
                console.warn(
                  '[predictions] Post-delivery scoring error:',
                  error instanceof Error ? error.message : 'Unknown error',
                );
              });
          }, 250);
          timer.unref?.();
        }
        // Non-blocking async AI commentary job enqueue + innings summary trigger.
        if (commentaryRepo && firstBall) {
          void (async () => {
            for (const d of deliveries) {
              await commentaryRepo.enqueueJobForBall(d.id, d.seq);
            }
            commentaryWorker?.kick();
          })().catch((error: unknown) => {
            console.warn(
              '[ai-commentary] Job enqueue error:',
              error instanceof Error ? error.message : 'Unknown error',
            );
          });
        }
        if (summaryService && firstBall && (overCompleted || firstBall.isWicket)) {
          void (async () => {
            const inningsList = await simulatorRepository?.getInnings(firstBall.matchId);
            if (!inningsList) return;
            for (const inn of inningsList) {
              if (inn.status === 'completed') {
                await summaryService?.generateForCompletedInnings({
                  matchIdOrSlug: firstBall.matchId,
                  inningsNumber: inn.inningsNumber,
                });
              }
            }
          })().catch((error: unknown) => {
            console.warn(
              '[ai-summary] Auto-summary error:',
              error instanceof Error ? error.message : 'Unknown error',
            );
          });
        }
        // Non-blocking async wicket push notification dispatch (skip DB lookup on non-wickets).
        const wicketDeliveries = deliveries.filter(
          (d) => d.isWicket && d.wicketType !== 'retired_hurt',
        );
        if (pushService && firstBall && wicketDeliveries.length > 0) {
          void (async () => {
            const match = await simulatorRepository?.findMatchByIdOrSlug(firstBall.matchId);
            for (const d of wicketDeliveries) {
              await pushService?.dispatchForDelivery(d, match?.slug ?? null);
            }
          })().catch((error: unknown) => {
            console.warn(
              '[push] Async wicket notification error:',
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
          optionalAuthenticateUser,
          ...(userRepo
            ? {
                userExistsCheck: async (userId: string) =>
                  Boolean(await userRepo?.findById(userId)),
              }
            : {}),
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

      const localFallbackModeration = new LocalFallbackModerationProvider();
      const moderationProvider =
        options.chatModerationProvider ??
        new LayeredModerationProvider(
          isConfiguredGeminiKey(env.GEMINI_API_KEY)
            ? new GeminiModerationProvider({
                apiKey: env.GEMINI_API_KEY,
                model: env.GEMINI_MODEL,
              })
            : null,
          localFallbackModeration,
        );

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
          optionalAuthenticateUser,
          ...(userRepo
            ? {
                userExistsCheck: async (userId: string) =>
                  Boolean(await userRepo?.findById(userId)),
              }
            : {}),
        }),
      );
    }

    if (commentaryRepo && summaryService) {
      const askService = new AskMatchService(simulatorRepository, geminiClient);
      const activeCommentaryWorker = commentaryWorker;
      app.use(
        '/api/matches',
        createAiRouter({
          askService,
          commentaryRepo,
          summaryService,
          simulatorRepo: simulatorRepository,
          authenticateUser,
          ...(activeCommentaryWorker
            ? { getCommentaryStatus: () => activeCommentaryWorker.getStatus() }
            : {}),
        }),
      );
    }
  }

  const cricketProvider: CricketDataProvider =
    options.cricketProvider ??
    (env.CRICKET_PROVIDER === 'sportmonks' && isConfiguredCricketApiKey(env.CRICKET_API_KEY)
      ? new SportmonksCricketProvider({
          apiKey: env.CRICKET_API_KEY,
          baseUrl: env.CRICKET_API_BASE_URL,
        })
      : new UnconfiguredCricketProvider());

  const realMatchSyncService =
    env.DATABASE_URL && !options.simulatorRepository
      ? new RealMatchSyncService(
          getPrismaClient(),
          cricketProvider,
          eventBus,
          env.CRICKET_SYNC_INTERVAL_MS,
        )
      : null;

  // Real provider-backed cricket data routes (NEVER returns mock/demo matches).
  app.use(
    '/api/live',
    createLiveCricketRouter({
      provider: cricketProvider,
      getLastSyncError: () => realMatchSyncService?.status.lastError ?? null,
    }),
  );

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
    commentaryWorker,
    summaryService,
    pushService,
    realMatchSyncService,
    cricketProvider,
    outboxPublisher,
    eventBus,
    realtimeMetrics,
    viewerPresence,
  };
}

export function createApp(env: ApiEnv, options: CreateAppOptions = {}): Express {
  return createAppBundle(env, options).app;
}
