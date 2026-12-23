import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaPushJobRepository } from '../src/push/push.job.repository.js';
import { PrismaPushSubscriptionRepository } from '../src/push/push.repository.js';
import { PushNotificationService, type PushSender } from '../src/push/push.service.js';
import type { StoredBallRecord } from '../src/simulator/simulator.types.js';

const testDbUrl = process.env['TEST_DATABASE_URL']?.trim();
const prodDbUrl = process.env['DATABASE_URL']?.trim();

function isSafeIsolatedTestDbUrl(url: string | undefined): boolean {
  if (!url) return false;
  if (prodDbUrl && url === prodDbUrl) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.pathname.toLowerCase().includes('test')
    );
  } catch {
    return false;
  }
}

const canRun = isSafeIsolatedTestDbUrl(testDbUrl);

const TEST_VAPID = {
  publicKey: 'BTestVapidPublicKey0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ',
  privateKey: 'test-vapid-private-key-never-exposed',
  subject: 'mailto:alerts@krikbuzz.example',
};

describe.skipIf(!canRun)('Phase 9 — Live PostgreSQL Push Job Queue Verification', () => {
  let prismaA: PrismaClient;
  let prismaB: PrismaClient;
  let testMatchId: string;
  let testInningsId: string;
  const createdUserIds: string[] = [];

  function makeWicketBall(
    seq: number,
    overrides: Partial<StoredBallRecord> = {},
  ): StoredBallRecord {
    return {
      id: randomUUID(),
      matchId: testMatchId,
      inningsId: testInningsId,
      seq,
      overNumber: Math.floor((seq - 1) / 6),
      ballNumber: ((seq - 1) % 6) + 1,
      runsBat: 0,
      extras: 0,
      totalRuns: 0,
      extraType: 'none',
      isLegal: true,
      isWicket: true,
      wicketType: 'bowled',
      batter: 'A. Sharma',
      nonStriker: 'V. Nair',
      dismissedBatter: 'A. Sharma',
      bowler: 'J. Rao',
      createdAt: new Date('2026-12-23T10:00:00.000Z'),
      ...overrides,
    };
  }

  async function createTestUserAndSub(suffix: string, endpoint: string) {
    const user = await prismaA.user.create({
      data: {
        name: `Push User ${suffix}`,
        email: `push-pg-${suffix}-${randomUUID().slice(0, 8)}@example.com`,
        passwordHash: 'hashed-password-placeholder',
        role: 'fan',
      },
    });
    createdUserIds.push(user.id);
    const subRepo = new PrismaPushSubscriptionRepository(prismaA);
    const sub = await subRepo.upsertForUser({
      userId: user.id,
      matchId: testMatchId,
      endpoint,
      p256dh: 'BOr4c7k6aExamplePublicKeyValue1234567890abcdef',
      auth: 'authSecret123456',
      enabled: true,
    });
    return { user, sub };
  }

  async function resetJobs() {
    await prismaA.pushNotificationJob.deleteMany({ where: { matchId: testMatchId } });
    await prismaA.pushSubscription.deleteMany({ where: { matchId: testMatchId } });
  }

  beforeAll(async () => {
    if (!testDbUrl) {
      throw new Error('TEST_DATABASE_URL is required for push.db.test.ts');
    }
    prismaA = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    prismaB = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await prismaA.$connect();
    await prismaB.$connect();

    const match = await prismaA.match.create({
      data: {
        slug: `push-pg-test-${randomUUID().slice(0, 8)}`,
        name: 'Push PG Concurrency Test',
        homeTeam: 'Test XI A',
        awayTeam: 'Test XI B',
        status: 'live',
      },
    });
    testMatchId = match.id;

    const innings = await prismaA.innings.create({
      data: {
        matchId: testMatchId,
        inningsNumber: 1,
        battingTeam: 'Test XI A',
        status: 'in_progress',
      },
    });
    testInningsId = innings.id;
  });

  afterAll(async () => {
    if (testMatchId) {
      await prismaA.match.deleteMany({ where: { id: testMatchId } });
    }
    if (createdUserIds.length > 0) {
      await prismaA.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prismaA?.$disconnect();
    await prismaB?.$disconnect();
  });

  it('skips locked rows cleanly using real PostgreSQL FOR UPDATE SKIP LOCKED across two connections', async () => {
    await resetJobs();
    const repoA = new PrismaPushJobRepository(prismaA);
    const repoB = new PrismaPushJobRepository(prismaB);

    const t0 = new Date('2026-12-23T10:00:00.000Z');
    await repoA.enqueueJob({
      matchId: testMatchId,
      seq: 101,
      notificationType: 'wicket',
      payload: { seq: 101 },
      maxAttempts: 3,
    });
    await repoA.enqueueJob({
      matchId: testMatchId,
      seq: 102,
      notificationType: 'wicket',
      payload: { seq: 102 },
      maxAttempts: 3,
    });

    // Force deterministic order so seq 101 is the first candidate.
    await prismaA.pushNotificationJob.update({
      where: {
        matchId_seq_notificationType: {
          matchId: testMatchId,
          seq: 101,
          notificationType: 'wicket',
        },
      },
      data: { nextAttemptAt: new Date(t0.getTime() - 2_000) },
    });
    await prismaA.pushNotificationJob.update({
      where: {
        matchId_seq_notificationType: {
          matchId: testMatchId,
          seq: 102,
          notificationType: 'wicket',
        },
      },
      data: { nextAttemptAt: new Date(t0.getTime() - 1_000) },
    });

    // Connection A holds an uncommitted row lock on seq=101 while Connection B claims limit=1.
    let signalLocked!: () => void;
    let releaseLock!: () => void;
    const lockedReady = new Promise<void>((resolve) => {
      signalLocked = resolve;
    });
    const allowCommit = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });

    const txPromise = prismaA.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM "public"."push_notification_jobs"
        WHERE match_id = ${testMatchId}::uuid AND seq = 101
        FOR UPDATE
      `;
      signalLocked();
      await allowCommit;
    });

    await lockedReady;

    const startMs = Date.now();
    const claimedByB = await repoB.claimNextJobs({
      workerId: 'pg-worker-b',
      limit: 1,
      leaseDurationMs: 30_000,
      now: t0,
    });
    const elapsedMs = Date.now() - startMs;

    // Must not block waiting for txA's lock, and must skip 101 to claim 102!
    expect(elapsedMs).toBeLessThan(2_000);
    expect(claimedByB).toHaveLength(1);
    expect(claimedByB[0]?.seq).toBe(102);
    expect(claimedByB[0]?.workerId).toBe('pg-worker-b');

    releaseLock();
    await txPromise;

    // After txA releases lock, worker-a can claim seq=101.
    const claimedByA = await repoA.claimNextJobs({
      workerId: 'pg-worker-a',
      limit: 1,
      leaseDurationMs: 30_000,
      now: t0,
    });
    expect(claimedByA).toHaveLength(1);
    expect(claimedByA[0]?.seq).toBe(101);
  });

  it('prevents duplicate notification claims and sends across two concurrent PostgreSQL workers', async () => {
    await resetJobs();
    await createTestUserAndSub('conc', 'https://push.example.com/pg-concurrent');

    const repoA = new PrismaPushJobRepository(prismaA);
    const repoB = new PrismaPushJobRepository(prismaB);
    const subRepoA = new PrismaPushSubscriptionRepository(prismaA);
    const subRepoB = new PrismaPushSubscriptionRepository(prismaB);

    const deliveredSeqs: number[] = [];
    const sender: PushSender = {
      sendNotification: vi.fn(async (_sub, payloadJson) => {
        const parsed = JSON.parse(payloadJson) as { seq: number };
        deliveredSeqs.push(parsed.seq);
        await new Promise((r) => setTimeout(r, 10));
      }),
    };

    const workerA = new PushNotificationService(subRepoA, repoA, TEST_VAPID, sender, {
      workerId: 'pg-instance-a',
      batchSize: 2,
    });
    const workerB = new PushNotificationService(subRepoB, repoB, TEST_VAPID, sender, {
      workerId: 'pg-instance-b',
      batchSize: 2,
    });

    // Duplicate enqueues of the same logical wicket produce only 1 DB row.
    const dup1 = await workerA.enqueueWicketJob(makeWicketBall(201), 'demo');
    const dup2 = await workerB.enqueueWicketJob(makeWicketBall(201), 'demo');
    expect(dup1.created).toBe(true);
    expect(dup2.created).toBe(false);

    for (const seq of [202, 203, 204, 205, 206]) {
      await workerA.enqueueWicketJob(makeWicketBall(seq), 'demo');
    }

    const totalJobs = await prismaA.pushNotificationJob.count({ where: { matchId: testMatchId } });
    expect(totalJobs).toBe(6);

    // Run both workers repeatedly in parallel until queue drains.
    const [resA1, resB1] = await Promise.all([workerA.processPending(), workerB.processPending()]);
    const [resA2, resB2] = await Promise.all([workerA.processPending(), workerB.processPending()]);
    const [resA3, resB3] = await Promise.all([workerA.processPending(), workerB.processPending()]);

    const totalClaimed =
      resA1.claimed + resB1.claimed + resA2.claimed + resB2.claimed + resA3.claimed + resB3.claimed;
    const totalSent = resA1.sent + resB1.sent + resA2.sent + resB2.sent + resA3.sent + resB3.sent;

    expect(totalClaimed).toBe(6);
    expect(totalSent).toBe(6);
    expect(deliveredSeqs.sort((a, b) => a - b)).toEqual([201, 202, 203, 204, 205, 206]);

    const sentRows = await prismaA.pushNotificationJob.count({
      where: { matchId: testMatchId, status: 'sent' },
    });
    expect(sentRows).toBe(6);
  });

  it('recovers crashed worker leases, fences stale workers, and fails exhausted crashed jobs in Postgres', async () => {
    await resetJobs();
    await createTestUserAndSub('crash', 'https://push.example.com/pg-crash');

    const repoA = new PrismaPushJobRepository(prismaA);
    const repoB = new PrismaPushJobRepository(prismaB);
    const subRepoB = new PrismaPushSubscriptionRepository(prismaB);

    const t0 = new Date('2026-12-23T12:00:00.000Z');
    await repoA.enqueueJob({
      matchId: testMatchId,
      seq: 301,
      notificationType: 'wicket',
      payload: {
        title: 'Krikbuzz Live — WICKET!',
        body: 'Recovered wicket',
        matchId: testMatchId,
        url: '/match/demo',
        seq: 301,
        timestamp: t0.toISOString(),
      },
      maxAttempts: 2,
    });
    await prismaA.pushNotificationJob.update({
      where: {
        matchId_seq_notificationType: {
          matchId: testMatchId,
          seq: 301,
          notificationType: 'wicket',
        },
      },
      data: { nextAttemptAt: new Date(t0.getTime() - 1_000) },
    });

    // Worker A claims and crashes (leaves processing row until lease expires).
    const claimedA = await repoA.claimNextJobs({
      workerId: 'crashed-pg-worker-a',
      limit: 1,
      leaseDurationMs: 5_000,
      now: t0,
    });
    expect(claimedA).toHaveLength(1);
    const jobId = claimedA[0]?.id ?? '';

    // Before expiry, Worker B cannot steal the lease.
    const tooEarly = await repoB.claimNextJobs({
      workerId: 'pg-worker-b',
      limit: 1,
      leaseDurationMs: 5_000,
      now: new Date(t0.getTime() + 4_000),
    });
    expect(tooEarly).toHaveLength(0);

    // After expiry, Worker B recovers and delivers it cleanly.
    const sendNotification = vi.fn(async () => undefined);
    const workerB = new PushNotificationService(
      subRepoB,
      repoB,
      TEST_VAPID,
      { sendNotification },
      { workerId: 'pg-worker-b', leaseDurationMs: 5_000, maxAttempts: 2 },
    );
    const recovered = await workerB.processPending(new Date(t0.getTime() + 6_000));
    expect(recovered).toEqual({ claimed: 1, sent: 1, removed: 0, retried: 0, failed: 0 });
    expect(sendNotification).toHaveBeenCalledTimes(1);

    // Stale Worker A is fenced out by worker_id.
    expect(await repoA.markFailed(jobId, 'crashed-pg-worker-a', 'stale error')).toBe(false);
    expect(await repoA.markSent(jobId, 'crashed-pg-worker-a')).toBe(false);

    const rowAfter = await prismaA.pushNotificationJob.findUnique({ where: { id: jobId } });
    expect(rowAfter?.status).toBe('sent');
    expect(rowAfter?.attempts).toBe(2);
    expect(rowAfter?.sentAt).not.toBeNull();

    // Job crashed after reaching maxAttempts transitions to failed instead of retrying infinitely.
    await repoA.enqueueJob({
      matchId: testMatchId,
      seq: 302,
      notificationType: 'wicket',
      payload: { seq: 302 },
      maxAttempts: 1,
    });
    await prismaA.pushNotificationJob.update({
      where: {
        matchId_seq_notificationType: {
          matchId: testMatchId,
          seq: 302,
          notificationType: 'wicket',
        },
      },
      data: { nextAttemptAt: new Date(t0.getTime() - 1_000) },
    });
    await repoA.claimNextJobs({
      workerId: 'crashed-max-worker',
      limit: 1,
      leaseDurationMs: 5_000,
      now: t0,
    });
    const postExpiry = await workerB.processPending(new Date(t0.getTime() + 6_000));
    expect(postExpiry.claimed).toBe(0);
    const failedRow = await prismaA.pushNotificationJob.findUnique({
      where: {
        matchId_seq_notificationType: {
          matchId: testMatchId,
          seq: 302,
          notificationType: 'wicket',
        },
      },
    });
    expect(failedRow?.status).toBe('failed');
  });

  it('retries temporary provider failures in Postgres, preserves delivered_subscription_ids, and cleans up 410 subscriptions', async () => {
    await resetJobs();
    const good = await createTestUserAndSub('good', 'https://push.example.com/pg-good');
    await createTestUserAndSub('expired', 'https://push.example.com/pg-expired');
    await createTestUserAndSub('flaky', 'https://push.example.com/pg-flaky');

    const repo = new PrismaPushJobRepository(prismaA);
    const subRepo = new PrismaPushSubscriptionRepository(prismaA);

    let goodSends = 0;
    let flakyAttempts = 0;
    const sender: PushSender = {
      sendNotification: vi.fn(async (sub) => {
        if (sub.endpoint.endsWith('/pg-good')) {
          goodSends += 1;
          return;
        }
        if (sub.endpoint.endsWith('/pg-expired')) {
          throw Object.assign(new Error('Gone'), { statusCode: 410 });
        }
        flakyAttempts += 1;
        if (flakyAttempts === 1) {
          throw new Error('Temporary 503');
        }
      }),
    };

    const service = new PushNotificationService(subRepo, repo, TEST_VAPID, sender, {
      workerId: 'pg-retry-worker',
      maxAttempts: 3,
      backoffBaseMs: 1_000,
      backoffMaxMs: 5_000,
    });

    const t0 = new Date('2026-12-23T13:00:00.000Z');
    await service.enqueueWicketJob(makeWicketBall(401), 'demo');
    await prismaA.pushNotificationJob.update({
      where: {
        matchId_seq_notificationType: {
          matchId: testMatchId,
          seq: 401,
          notificationType: 'wicket',
        },
      },
      data: { nextAttemptAt: new Date(t0.getTime() - 1_000) },
    });

    const first = await service.processPending(t0);
    expect(first).toEqual({ claimed: 1, sent: 1, removed: 1, retried: 1, failed: 0 });

    const midRow = await prismaA.pushNotificationJob.findUnique({
      where: {
        matchId_seq_notificationType: {
          matchId: testMatchId,
          seq: 401,
          notificationType: 'wicket',
        },
      },
    });
    expect(midRow?.status).toBe('pending');
    expect(midRow?.sentAt).toBeNull();
    expect(midRow?.deliveredSubscriptionIds).toContain(good.sub.id);
    expect(
      await prismaA.pushSubscription.findUnique({
        where: { endpoint: 'https://push.example.com/pg-expired' },
      }),
    ).toBeNull();

    // Retry after backoff: good device must NOT be re-sent; flaky device succeeds and job marks sent.
    const second = await service.processPending(new Date(t0.getTime() + 10_000));
    expect(second).toEqual({ claimed: 1, sent: 1, removed: 0, retried: 0, failed: 0 });
    expect(goodSends).toBe(1);
    expect(flakyAttempts).toBe(2);

    const finalRow = await prismaA.pushNotificationJob.findUnique({
      where: {
        matchId_seq_notificationType: {
          matchId: testMatchId,
          seq: 401,
          notificationType: 'wicket',
        },
      },
    });
    expect(finalRow?.status).toBe('sent');
    expect(finalRow?.sentAt).not.toBeNull();
    expect(finalRow?.lastError).toBeNull();
  });
});
