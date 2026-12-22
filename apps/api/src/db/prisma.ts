import { PrismaClient } from '@prisma/client';

// Reuse a single PrismaClient across warm reloads/serverless invocations to
// avoid exhausting PostgreSQL connection pools (Neon / PgBouncer best practice).
const globalForPrisma = globalThis as unknown as {
  krikbuzzPrisma?: PrismaClient | undefined;
};

export function getPrismaClient(): PrismaClient {
  if (!globalForPrisma.krikbuzzPrisma) {
    globalForPrisma.krikbuzzPrisma = new PrismaClient({
      log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
    });
  }
  return globalForPrisma.krikbuzzPrisma;
}

export async function disconnectPrisma(): Promise<void> {
  if (globalForPrisma.krikbuzzPrisma) {
    await globalForPrisma.krikbuzzPrisma.$disconnect();
    globalForPrisma.krikbuzzPrisma = undefined;
  }
}

export type DatabaseHealthState = 'connected' | 'disconnected' | 'unconfigured';

export async function checkDatabaseHealth(): Promise<DatabaseHealthState> {
  if (!process.env.DATABASE_URL) {
    return 'unconfigured';
  }

  try {
    await getPrismaClient().$queryRaw`SELECT 1`;
    return 'connected';
  } catch {
    return 'disconnected';
  }
}
