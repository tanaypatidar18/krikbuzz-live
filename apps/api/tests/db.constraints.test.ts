import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const currentDir = dirname(fileURLToPath(import.meta.url));
const schemaPath = resolve(currentDir, '../../../prisma/schema.prisma');
const migrationPath = resolve(
  currentDir,
  '../../../prisma/migrations/20261222000000_init/migration.sql',
);

describe('Database schema & migration contract tests (static)', () => {
  const schema = readFileSync(schemaPath, 'utf8');
  const migrationSql = readFileSync(migrationPath, 'utf8');

  it('defines all required Phase 3 models and enums', () => {
    for (const model of [
      'model User',
      'model Match',
      'model Innings',
      'model Ball',
      'model Prediction',
      'model ChatMessage',
      'model Commentary',
    ]) {
      expect(schema).toContain(model);
    }

    expect(schema).toContain('ZERO_TO_FIVE @map("0-5")');
    expect(schema).toContain('SIX_TO_TEN   @map("6-10")');
    expect(schema).toContain('ELEVEN_PLUS  @map("11+")');
  });

  it('declares required unique constraints in both schema and migration SQL', () => {
    expect(schema).toContain('@@unique([matchId, seq])');
    expect(schema).toContain('@@unique([userId, matchId, innings, over])');
    expect(schema).toContain('ballId    String           @unique');

    expect(migrationSql).toContain('CREATE UNIQUE INDEX "users_email_key" ON "users"("email")');
    expect(migrationSql).toContain(
      'CREATE UNIQUE INDEX "balls_match_id_seq_key" ON "balls"("match_id", "seq")',
    );
    expect(migrationSql).toContain(
      'CREATE UNIQUE INDEX "predictions_user_id_match_id_innings_over_key" ON "predictions"("user_id", "match_id", "innings", "over")',
    );
    expect(migrationSql).toContain(
      'CREATE UNIQUE INDEX "commentaries_ball_id_key" ON "commentaries"("ball_id")',
    );
  });
});

// Live PostgreSQL constraint tests run ONLY when an isolated TEST_DATABASE_URL is provided.
const testDbUrl = process.env.TEST_DATABASE_URL;

describe.runIf(Boolean(testDbUrl))('Live PostgreSQL constraint tests', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = new PrismaClient({ datasources: { db: { url: testDbUrl as string } } });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('enforces user email, ball sequence, prediction uniqueness, and commentary uniqueness', async () => {
    const email = `dbtest-${Date.now()}@example.com`;
    const user = await prisma.user.create({
      data: { name: 'DB Test', email, passwordHash: 'hashed-value', role: 'fan' },
    });
    const match = await prisma.match.create({
      data: { name: 'DB Test Match' },
    });
    const innings = await prisma.innings.create({
      data: { matchId: match.id, inningsNumber: 1, battingTeam: 'Team A' },
    });

    try {
      await expect(
        prisma.user.create({
          data: { name: 'Dup', email, passwordHash: 'hashed-value', role: 'fan' },
        }),
      ).rejects.toMatchObject({ code: 'P2002' });

      const ball = await prisma.ball.create({
        data: {
          matchId: match.id,
          inningsId: innings.id,
          seq: 1,
          overNumber: 0,
          ballNumber: 1,
          runsBat: 4,
          extras: 0,
          totalRuns: 4,
          isLegal: true,
          isWicket: false,
          batter: 'Batter A',
          bowler: 'Bowler B',
        },
      });

      await expect(
        prisma.ball.create({
          data: {
            matchId: match.id,
            inningsId: innings.id,
            seq: 1,
            overNumber: 0,
            ballNumber: 2,
            batter: 'Batter A',
            bowler: 'Bowler B',
          },
        }),
      ).rejects.toMatchObject({ code: 'P2002' });

      await prisma.prediction.create({
        data: {
          userId: user.id,
          matchId: match.id,
          innings: 1,
          over: 1,
          bucket: 'SIX_TO_TEN',
        },
      });

      await expect(
        prisma.prediction.create({
          data: {
            userId: user.id,
            matchId: match.id,
            innings: 1,
            over: 1,
            bucket: 'ELEVEN_PLUS',
          },
        }),
      ).rejects.toMatchObject({ code: 'P2002' });

      await prisma.commentary.create({
        data: { ballId: ball.id, seq: 1, text: 'Four through cover.', status: 'ready' },
      });

      await expect(
        prisma.commentary.create({
          data: { ballId: ball.id, seq: 1, text: 'Duplicate.', status: 'ready' },
        }),
      ).rejects.toMatchObject({ code: 'P2002' });
    } finally {
      await prisma.match.delete({ where: { id: match.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
  });
});
