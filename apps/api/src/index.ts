import { createServer } from 'node:http';
import { createAppBundle } from './app.js';
import { getAllowedOrigins, getEnv } from './config/env.js';
import { disconnectPrisma } from './db/prisma.js';
import { WebSocketHub } from './websocket/ws.hub.js';

function bootstrap(): void {
  const env = getEnv();

  if (env.NODE_ENV === 'production' && !env.JWT_SECRET) {
    throw new Error('JWT_SECRET is required when NODE_ENV=production.');
  }

  const {
    app,
    simulatorRepository,
    simulatorService,
    simulatorScheduler,
    predictionsService,
    chatRateLimiter,
    commentaryWorker,
    pushService,
    realMatchSyncService,
    outboxPublisher,
    eventBus,
    realtimeMetrics,
    viewerPresence,
  } = createAppBundle(env);

  // Explicit http.Server hosts both Express REST routes and the `/ws` WebSocket hub
  // on the same port. Deploy this service on a persistent Node.js host (not Vercel serverless).
  const server = createServer(app);
  const wsHub = simulatorRepository
    ? new WebSocketHub({
        server,
        simulatorRepository,
        bus: eventBus,
        metrics: realtimeMetrics,
        viewerPresence,
        onViewerConnected: (matchId) => {
          commentaryWorker?.onViewerConnected(matchId);
        },
        allowedOrigins: getAllowedOrigins(env),
      })
    : null;

  server.listen(env.API_PORT, '0.0.0.0', () => {
    console.info(
      `[krikbuzz-api] Listening on http://localhost:${env.API_PORT} (env: ${env.NODE_ENV}, bus: ${eventBus.kind})`,
    );
    if (!env.JWT_SECRET) {
      console.warn(
        '[krikbuzz-api] JWT_SECRET is not set — auth routes are disabled in this local instance.',
      );
    }

    if (outboxPublisher) {
      outboxPublisher.start();
    }
    if (commentaryWorker) {
      commentaryWorker.start();
    }
    if (pushService) {
      pushService.start();
    }
    if (realMatchSyncService) {
      realMatchSyncService.start();
    }

    // Idempotently ensure the `demo` match exists when PostgreSQL is configured.
    // Auto-start the always-live `demo` simulator continuously (every <= 3s, looping on
    // completion) unless explicitly disabled via SIMULATOR_AUTO_START_DEMO=false or NODE_ENV=test.
    const shouldAutoStartDemo = env.NODE_ENV !== 'test' && (env.SIMULATOR_AUTO_START_DEMO ?? true);
    if (simulatorService) {
      void simulatorService
        .ensureDemoMatch()
        .then((board) => {
          // Recover any completed overs whose predictions remained pending across restarts.
          if (predictionsService) {
            void predictionsService.scorePendingCompletedOvers(board.id).catch((error: unknown) => {
              console.warn(
                '[krikbuzz-api] Startup prediction recovery skipped:',
                error instanceof Error ? error.message : 'Unknown error',
              );
            });
          }
          if (shouldAutoStartDemo && simulatorScheduler) {
            const started = simulatorScheduler.start(board.id, env.SIMULATOR_DEFAULT_INTERVAL_MS, {
              loopOnComplete: true,
            });
            if (started) {
              console.info(
                `[krikbuzz-api] Auto-started always-live DEMO simulator (match=demo, interval=${env.SIMULATOR_DEFAULT_INTERVAL_MS}ms, loop=true)`,
              );
            }
          }
        })
        .catch((error: unknown) => {
          console.warn(
            '[krikbuzz-api] Demo match bootstrap skipped:',
            error instanceof Error ? error.message : 'Unknown error',
          );
        });
    }
  });

  const shutdown = (signal: NodeJS.Signals): void => {
    console.info(
      `[krikbuzz-api] Received ${signal}. Stopping scheduler, outbox, WS hub & server...`,
    );
    simulatorScheduler?.stopAll();
    outboxPublisher?.stop();
    commentaryWorker?.stop();
    pushService?.stop();
    realMatchSyncService?.stop();

    void (async () => {
      if (wsHub) {
        await wsHub.close();
      }
      if (chatRateLimiter?.close) {
        await chatRateLimiter.close();
      }
      await eventBus.close();
      await new Promise<void>((resolve) => {
        server.close((error) => {
          if (error) {
            console.error('[krikbuzz-api] Error during HTTP shutdown:', error);
            process.exitCode = 1;
          }
          resolve();
        });
      });
      await disconnectPrisma();
      process.exit();
    })();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap();
