import { createServer } from 'node:http';
import { createApp } from './app.js';
import { getEnv } from './config/env.js';

function bootstrap(): void {
  const env = getEnv();
  const app = createApp(env);

  // Use an explicit http.Server so Phase 4 can attach the WebSocket upgrade
  // handler to the same port without refactoring bootstrap.
  const server = createServer(app);

  server.listen(env.API_PORT, () => {
    console.info(
      `[krikbuzz-api] Listening on http://localhost:${env.API_PORT} (env: ${env.NODE_ENV})`,
    );
  });

  const shutdown = (signal: NodeJS.Signals): void => {
    console.info(`[krikbuzz-api] Received ${signal}. Closing HTTP server...`);
    server.close((error) => {
      if (error) {
        console.error('[krikbuzz-api] Error during shutdown:', error);
        process.exitCode = 1;
      }
      process.exit();
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap();
