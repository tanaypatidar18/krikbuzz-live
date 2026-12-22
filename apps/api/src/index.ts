import { createServer } from 'node:http';
import { createAppBundle } from './app.js';
import { getEnv } from './config/env.js';
import { disconnectPrisma } from './db/prisma.js';

function bootstrap(): void {
  const env = getEnv();

  if (env.NODE_ENV === 'production' && !env.JWT_SECRET) {
    throw new Error('JWT_SECRET is required when NODE_ENV=production.');
  }

  const { app, simulatorService, simulatorScheduler } = createAppBundle(env);

  // Use an explicit http.Server so Phase 5 can attach the WebSocket upgrade
  // handler to the same port without refactoring bootstrap.
  const server = createServer(app);

  server.listen(env.API_PORT, () => {
    console.info(
      `[krikbuzz-api] Listening on http://localhost:${env.API_PORT} (env: ${env.NODE_ENV})`,
    );
    if (!env.JWT_SECRET) {
      console.warn(
        '[krikbuzz-api] JWT_SECRET is not set — auth routes are disabled in this local instance.',
      );
    }

    // Idempotently ensure the `demo` match exists when PostgreSQL is configured.
    // Continuous auto-simulation is opt-in via admin POST /api/matches/demo/simulate
    // ({ action: "start" }) so restarts never trigger uncontrolled writes.
    if (simulatorService) {
      void simulatorService.ensureDemoMatch().catch((error: unknown) => {
        console.warn(
          '[krikbuzz-api] Demo match bootstrap skipped:',
          error instanceof Error ? error.message : 'Unknown error',
        );
      });
    }
  });

  const shutdown = (signal: NodeJS.Signals): void => {
    console.info(`[krikbuzz-api] Received ${signal}. Stopping scheduler & closing server...`);
    simulatorScheduler?.stopAll();
    server.close((error) => {
      if (error) {
        console.error('[krikbuzz-api] Error during HTTP shutdown:', error);
        process.exitCode = 1;
      }
      void disconnectPrisma().finally(() => {
        process.exit();
      });
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap();
