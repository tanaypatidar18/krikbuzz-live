import { createServer } from 'node:http';
import { createApp } from './app.js';
import { getEnv } from './config/env.js';
import { disconnectPrisma } from './db/prisma.js';

function bootstrap(): void {
  const env = getEnv();

  // Never allow a production server to start without JWT_SECRET configured.
  if (env.NODE_ENV === 'production' && !env.JWT_SECRET) {
    throw new Error('JWT_SECRET is required when NODE_ENV=production.');
  }

  const app = createApp(env);

  // Use an explicit http.Server so Phase 4 can attach the WebSocket upgrade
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
  });

  const shutdown = (signal: NodeJS.Signals): void => {
    console.info(`[krikbuzz-api] Received ${signal}. Closing HTTP server...`);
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
