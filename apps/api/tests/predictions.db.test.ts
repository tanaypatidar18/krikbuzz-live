import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaPredictionsRepository } from '../src/predictions/predictions.repository.js';
import { PrismaSimulatorRepository } from '../src/simulator/simulator.repository.js';

// Runs ONLY when an isolated TEST_DATABASE_URL is configured (never touches production Supabase).
const testDbUrl = process.env.TEST_DATABASE_URL;

describe.runIf(Boolean(testDbUrl))(
  'Phase 6 — Live PostgreSQL prediction locking & scoring tests',
  () => {
    let prisma: PrismaClient;
    let predRepo: PrismaPredictionsRepository;
    let simRepo: PrismaSimulatorRepository;

    beforeAll(() => {
      prisma = new PrismaClient({ datasources: { db: { url: testDbUrl as string } } });
      predRepo = new PrismaPredictionsRepository(prisma);
      simRepo = new PrismaSimulatorRepository(prisma);
    });

    afterAll(async () => {
      await prisma.$disconnect();
    });

    it('enforces UNIQUE(user_id, match_id, innings, over) and exactly-once scoring under concurrency', async () => {
      const user = await prisma.user.create({
        data: {
          name: 'P6 DB User',
          email: `p6-${Date.now()}@example.com`,
          passwordHash: 'hashed',
          role: 'fan',
        },
      });
      const match = await prisma.match.create({
        data: {
          name: 'P6 DB Test Match',
          oversPerInnings: 2,
          innings: {
            create: [{ inningsNumber: 1, battingTeam: 'Team A', status: 'not_started' }],
          },
        },
      });

      try {
        const [a, b] = await Promise.allSettled([
          predRepo.submitPredictionAtomic({
            userId: user.id,
            matchIdOrSlug: match.id,
            innings: 1,
            over: 1,
            bucket: '6-10',
          }),
          predRepo.submitPredictionAtomic({
            userId: user.id,
            matchIdOrSlug: match.id,
            innings: 1,
            over: 1,
            bucket: '11+',
          }),
        ]);
        const fulfilled = [a, b].filter((r) => r.status === 'fulfilled');
        expect(fulfilled).toHaveLength(1);

        // Complete 6 legal balls
        let legal = 0;
        while (legal < 6) {
          const res = await simRepo.recordNextDeliveryAtomic({
            matchId: match.id,
            seed: 'p6-db-test',
          });
          legal = res.balls.filter((ball) => ball.isLegal).length;
        }

        const [s1, s2] = await Promise.all([
          predRepo.scoreCompletedOverAtomic({ matchId: match.id, innings: 1, over: 1 }),
          predRepo.scoreCompletedOverAtomic({ matchId: match.id, innings: 1, over: 1 }),
        ]);
        const scoredCount = [s1, s2].filter(Boolean).length;
        expect(scoredCount).toBe(1);
      } finally {
        await prisma.match.delete({ where: { id: match.id } });
        await prisma.user.delete({ where: { id: user.id } });
      }
    });
  },
);
