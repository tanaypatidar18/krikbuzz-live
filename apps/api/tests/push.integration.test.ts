import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAppBundle } from '../src/app.js';
import { getEnv } from '../src/config/env.js';
import type {
  ClaimPushJobsInput,
  EnqueuePushJobInput,
  PushJobRepository,
  StoredPushNotificationJob,
} from '../src/push/push.job.repository.js';
import type {
  PushSubscriptionRepository,
  StoredPushSubscription,
  UpsertGuestPushSubscriptionInput,
  UpsertPushSubscriptionInput,
} from '../src/push/push.repository.js';
import { PushNotificationService, type PushSender } from '../src/push/push.service.js';
import type { StoredBallRecord } from '../src/simulator/simulator.types.js';
import {
  InMemoryOutboxRepository,
  InMemorySimulatorLock,
  InMemorySimulatorRepository,
} from './helpers/in-memory-simulator.js';
import { InMemoryUserRepository } from './helpers/in-memory-user-repo.js';

class InMemoryPushSubscriptionRepository implements PushSubscriptionRepository {
  public readonly rows: StoredPushSubscription[] = [];

  async upsertForUser(input: UpsertPushSubscriptionInput): Promise<StoredPushSubscription> {
    const existing = this.rows.find((r) => r.endpoint === input.endpoint);
    if (existing) {
      const isMatchingGuestClaim =
        existing.userId === null &&
        Boolean(input.guestTokenHash) &&
        existing.guestTokenHash === input.guestTokenHash;
      if (existing.userId !== input.userId && !isMatchingGuestClaim) {
        throw new Error('SUBSCRIPTION_OWNERSHIP_CONFLICT');
      }
      const updated: StoredPushSubscription = {
        ...existing,
        userId: input.userId,
        guestTokenHash: null,
        matchId: input.matchId,
        p256dh: input.p256dh,
        auth: input.auth,
        enabled: input.enabled,
        updatedAt: new Date(),
      };
      const idx = this.rows.findIndex((r) => r.id === existing.id);
      this.rows[idx] = updated;
      return updated;
    }
    const created: StoredPushSubscription = {
      id: randomUUID(),
      userId: input.userId,
      guestTokenHash: null,
      matchId: input.matchId,
      endpoint: input.endpoint,
      p256dh: input.p256dh,
      auth: input.auth,
      enabled: input.enabled,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.rows.push(created);
    return created;
  }

  async upsertForGuest(input: UpsertGuestPushSubscriptionInput): Promise<StoredPushSubscription> {
    const existing = this.rows.find((r) => r.endpoint === input.endpoint);
    if (
      existing &&
      (existing.userId !== null || existing.guestTokenHash !== input.guestTokenHash)
    ) {
      throw new Error('SUBSCRIPTION_OWNERSHIP_CONFLICT');
    }
    if (existing) {
      const updated: StoredPushSubscription = {
        ...existing,
        matchId: input.matchId,
        p256dh: input.p256dh,
        auth: input.auth,
        enabled: input.enabled,
        updatedAt: new Date(),
      };
      const idx = this.rows.findIndex((r) => r.id === existing.id);
      this.rows[idx] = updated;
      return updated;
    }
    const created: StoredPushSubscription = {
      id: randomUUID(),
      userId: null,
      guestTokenHash: input.guestTokenHash,
      matchId: input.matchId,
      endpoint: input.endpoint,
      p256dh: input.p256dh,
      auth: input.auth,
      enabled: input.enabled,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.rows.push(created);
    return created;
  }

  async deleteOwnedByUser(
    userId: string,
    endpoint: string,
  ): Promise<'deleted' | 'forbidden' | 'not_found'> {
    const idx = this.rows.findIndex((r) => r.endpoint === endpoint);
    if (idx === -1) return 'not_found';
    if (this.rows[idx]?.userId !== userId) return 'forbidden';
    this.rows.splice(idx, 1);
    return 'deleted';
  }

  async deleteOwnedByGuest(
    guestTokenHash: string,
    endpoint: string,
  ): Promise<'deleted' | 'forbidden' | 'not_found'> {
    const idx = this.rows.findIndex((r) => r.endpoint === endpoint);
    if (idx === -1) return 'not_found';
    const row = this.rows[idx];
    if (!row || row.userId !== null || row.guestTokenHash !== guestTokenHash) return 'forbidden';
    this.rows.splice(idx, 1);
    return 'deleted';
  }

  async deleteByEndpoint(endpoint: string): Promise<void> {
    const idx = this.rows.findIndex((r) => r.endpoint === endpoint);
    if (idx !== -1) this.rows.splice(idx, 1);
  }

  async listByUser(userId: string): Promise<StoredPushSubscription[]> {
    return this.rows.filter((r) => r.userId === userId);
  }

  async listByGuest(guestTokenHash: string): Promise<StoredPushSubscription[]> {
    return this.rows.filter((r) => r.guestTokenHash === guestTokenHash);
  }

  async listActiveForMatch(matchId: string): Promise<StoredPushSubscription[]> {
    return this.rows.filter((r) => r.enabled && (r.matchId === matchId || r.matchId === null));
  }
}

/**
 * Isolated in-memory mirror of `PrismaPushJobRepository` enforcing the exact same
 * UNIQUE(matchId, seq, notificationType), atomic claim semantics, lease expiry,
 * workerId fencing, and partial delivery tracking across concurrent workers/instances.
 */
class InMemoryPushJobRepository implements PushJobRepository {
  public readonly jobs: StoredPushNotificationJob[] = [];

  async enqueueJob(input: EnqueuePushJobInput): Promise<{ readonly created: boolean }> {
    const duplicate = this.jobs.some(
      (j) =>
        j.matchId === input.matchId &&
        j.seq === input.seq &&
        j.notificationType === input.notificationType,
    );
    if (duplicate) {
      return { created: false };
    }
    const now = new Date();
    this.jobs.push({
      id: randomUUID(),
      matchId: input.matchId,
      seq: input.seq,
      notificationType: input.notificationType,
      payload: input.payload,
      status: 'pending',
      attempts: 0,
      maxAttempts: input.maxAttempts,
      workerId: null,
      leaseExpiresAt: null,
      nextAttemptAt: new Date(0),
      lastError: null,
      deliveredSubscriptionIds: [],
      sentAt: null,
      createdAt: now,
      updatedAt: now,
    });
    return { created: true };
  }

  async claimNextJobs(input: ClaimPushJobsInput): Promise<StoredPushNotificationJob[]> {
    const now = input.now ?? new Date();
    const nowMs = now.getTime();
    const leaseExpiresAt = new Date(nowMs + input.leaseDurationMs);

    // Fail any crashed processing job whose lease expired after exhausting max attempts.
    for (let i = 0; i < this.jobs.length; i += 1) {
      const job = this.jobs[i];
      if (
        job &&
        job.status === 'processing' &&
        job.leaseExpiresAt !== null &&
        job.leaseExpiresAt.getTime() <= nowMs &&
        job.attempts >= job.maxAttempts
      ) {
        this.jobs[i] = {
          ...job,
          status: 'failed',
          lastError: job.lastError ?? 'Worker lease expired after max attempts.',
          workerId: null,
          leaseExpiresAt: null,
          updatedAt: now,
        };
      }
    }

    const candidates = this.jobs
      .filter(
        (j) =>
          (j.status === 'pending' && j.nextAttemptAt.getTime() <= nowMs) ||
          (j.status === 'processing' &&
            j.leaseExpiresAt !== null &&
            j.leaseExpiresAt.getTime() <= nowMs &&
            j.attempts < j.maxAttempts),
      )
      .sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime() || a.seq - b.seq)
      .slice(0, input.limit);

    const claimed: StoredPushNotificationJob[] = [];
    for (const c of candidates) {
      const idx = this.jobs.findIndex((j) => j.id === c.id);
      const current = this.jobs[idx];
      if (!current) continue;
      const updated: StoredPushNotificationJob = {
        ...current,
        status: 'processing',
        workerId: input.workerId,
        leaseExpiresAt,
        attempts: current.attempts + 1,
        updatedAt: now,
      };
      this.jobs[idx] = updated;
      claimed.push({
        ...updated,
        deliveredSubscriptionIds: [...updated.deliveredSubscriptionIds],
      });
    }
    return claimed;
  }

  async recordDeliveredSubscription(
    jobId: string,
    workerId: string,
    subscriptionId: string,
  ): Promise<void> {
    const idx = this.jobs.findIndex(
      (j) => j.id === jobId && j.status === 'processing' && j.workerId === workerId,
    );
    const current = this.jobs[idx];
    if (!current) return;
    if (!current.deliveredSubscriptionIds.includes(subscriptionId)) {
      this.jobs[idx] = {
        ...current,
        deliveredSubscriptionIds: [...current.deliveredSubscriptionIds, subscriptionId],
        updatedAt: new Date(),
      };
    }
  }

  async markSent(jobId: string, workerId: string): Promise<boolean> {
    const idx = this.jobs.findIndex(
      (j) => j.id === jobId && j.status === 'processing' && j.workerId === workerId,
    );
    const current = this.jobs[idx];
    if (!current) return false;
    const now = new Date();
    this.jobs[idx] = {
      ...current,
      status: 'sent',
      workerId: null,
      leaseExpiresAt: null,
      lastError: null,
      sentAt: now,
      updatedAt: now,
    };
    return true;
  }

  async scheduleRetry(
    jobId: string,
    workerId: string,
    nextAttemptAt: Date,
    errorMessage: string,
  ): Promise<boolean> {
    const idx = this.jobs.findIndex(
      (j) => j.id === jobId && j.status === 'processing' && j.workerId === workerId,
    );
    const current = this.jobs[idx];
    if (!current) return false;
    this.jobs[idx] = {
      ...current,
      status: 'pending',
      workerId: null,
      leaseExpiresAt: null,
      nextAttemptAt,
      lastError: errorMessage.slice(0, 500),
      updatedAt: new Date(),
    };
    return true;
  }

  async markFailed(jobId: string, workerId: string, errorMessage: string): Promise<boolean> {
    const idx = this.jobs.findIndex(
      (j) => j.id === jobId && j.status === 'processing' && j.workerId === workerId,
    );
    const current = this.jobs[idx];
    if (!current) return false;
    this.jobs[idx] = {
      ...current,
      status: 'failed',
      workerId: null,
      leaseExpiresAt: null,
      lastError: errorMessage.slice(0, 500),
      updatedAt: new Date(),
    };
    return true;
  }
}

const TEST_ENV = {
  ...getEnv(),
  JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars-long!!',
  JWT_EXPIRES_IN: '1h',
  JWT_ISSUER: 'krikbuzz-live-test',
  JWT_AUDIENCE: 'krikbuzz-live-users',
  VAPID_PUBLIC_KEY:
    'BTestVapidPublicKey0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ',
  VAPID_PRIVATE_KEY: 'test-vapid-private-key-never-exposed-to-client',
  VAPID_SUBJECT: 'mailto:alerts@krikbuzz.example',
};

const TEST_VAPID = {
  publicKey: TEST_ENV.VAPID_PUBLIC_KEY,
  privateKey: TEST_ENV.VAPID_PRIVATE_KEY,
  subject: TEST_ENV.VAPID_SUBJECT,
};

function makeBall(overrides: Partial<StoredBallRecord> = {}): StoredBallRecord {
  return {
    id: randomUUID(),
    matchId: 'match-demo-uuid',
    inningsId: 'innings-1-uuid',
    seq: 1,
    overNumber: 0,
    ballNumber: 1,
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

function buildTestHarness() {
  const userRepo = new InMemoryUserRepository();
  const simRepo = new InMemorySimulatorRepository();
  const simLock = new InMemorySimulatorLock();
  const outboxRepo = new InMemoryOutboxRepository();
  const pushRepo = new InMemoryPushSubscriptionRepository();
  const pushJobRepo = new InMemoryPushJobRepository();
  const sent: { endpoint: string; payload: string }[] = [];
  const pushSender: PushSender = {
    sendNotification: vi.fn(async (sub, payloadJson) => {
      sent.push({ endpoint: sub.endpoint, payload: payloadJson });
    }),
  };

  const bundle = createAppBundle(TEST_ENV, {
    userRepository: userRepo,
    simulatorRepository: simRepo,
    simulatorLock: simLock,
    outboxRepository: outboxRepo,
    pushRepository: pushRepo,
    pushJobRepository: pushJobRepo,
    pushSender,
  });

  return { bundle, simRepo, pushRepo, pushJobRepo, pushSender, sent };
}

async function signupUser(
  app: ReturnType<typeof createAppBundle>['app'],
  email: string,
  name: string,
) {
  const res = await request(app).post('/api/auth/signup').send({
    email,
    password: 'StrongPassword123!',
    name,
  });
  expect(res.status).toBe(201);
  return {
    token: res.body.token as string,
    userId: res.body.user.id as string,
  };
}

describe('Phase 9 — Durable Wicket Push Notifications API & Multi-Instance Deduplication', () => {
  const validSubPayload = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/device-alpha',
    keys: {
      p256dh: 'BOr4c7k6aExamplePublicKeyValue1234567890abcdef',
      auth: 'authSecret123456',
    },
    matchId: 'demo',
    enabled: true,
  };

  it('rejects unauthenticated access to all push endpoints (401)', async () => {
    const { bundle } = buildTestHarness();
    expect((await request(bundle.app).get('/api/push/status')).status).toBe(401);
    expect(
      (await request(bundle.app).post('/api/push/subscribe').send(validSubPayload)).status,
    ).toBe(401);
    expect(
      (
        await request(bundle.app)
          .delete('/api/push/subscribe')
          .send({ endpoint: validSubPayload.endpoint })
      ).status,
    ).toBe(401);
  });

  it('validates HTTPS endpoints and returns 422 on insecure or malformed payloads', async () => {
    const { bundle } = buildTestHarness();
    const alice = await signupUser(bundle.app, 'alice-push@example.com', 'Alice');

    const res = await request(bundle.app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({
        ...validSubPayload,
        endpoint: 'http://insecure.example.com/push',
      });
    expect(res.status).toBe(422);
  });

  it('supports register, idempotent upsert, status (never exposes private key), and unsubscribe', async () => {
    const { bundle, simRepo, pushRepo } = buildTestHarness();
    const demoMatch = await simRepo.createMatch({
      slug: 'demo',
      name: 'Demo Match',
      homeTeam: 'Mumbai',
      awayTeam: 'Bengaluru',
      oversPerInnings: 20,
      maxWickets: 10,
    });

    const alice = await signupUser(bundle.app, 'alice2@example.com', 'Alice');

    const sub1 = await request(bundle.app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${alice.token}`)
      .send(validSubPayload);
    expect(sub1.status).toBe(201);
    expect(sub1.body.subscription.matchId).toBe(demoMatch.id);

    const sub2 = await request(bundle.app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ ...validSubPayload, enabled: true });
    expect(sub2.status).toBe(201);
    expect(pushRepo.rows).toHaveLength(1);

    const status = await request(bundle.app)
      .get('/api/push/status')
      .set('Authorization', `Bearer ${alice.token}`);
    expect(status.status).toBe(200);
    expect(status.body).toEqual({
      configured: true,
      publicKey: TEST_ENV.VAPID_PUBLIC_KEY,
      subscribedCount: 1,
      matchIds: [demoMatch.id],
    });
    expect(JSON.stringify(status.body)).not.toContain(TEST_ENV.VAPID_PRIVATE_KEY);

    const delOk = await request(bundle.app)
      .delete('/api/push/subscribe')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ endpoint: validSubPayload.endpoint });
    expect(delOk.status).toBe(200);
    expect(pushRepo.rows).toHaveLength(0);

    const delMissing = await request(bundle.app)
      .delete('/api/push/subscribe')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ endpoint: validSubPayload.endpoint });
    expect(delMissing.status).toBe(404);
  });

  it('prevents one user from hijacking or deleting another user subscription (403)', async () => {
    const { bundle, simRepo } = buildTestHarness();
    await simRepo.createMatch({
      slug: 'demo',
      name: 'Demo Match',
      homeTeam: 'Mumbai',
      awayTeam: 'Bengaluru',
      oversPerInnings: 20,
      maxWickets: 10,
    });

    const alice = await signupUser(bundle.app, 'owner-alice@example.com', 'Alice');
    const bob = await signupUser(bundle.app, 'owner-bob@example.com', 'Bob');

    expect(
      (
        await request(bundle.app)
          .post('/api/push/subscribe')
          .set('Authorization', `Bearer ${alice.token}`)
          .send(validSubPayload)
      ).status,
    ).toBe(201);

    const hijack = await request(bundle.app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${bob.token}`)
      .send(validSubPayload);
    expect(hijack.status).toBe(403);

    const stealDelete = await request(bundle.app)
      .delete('/api/push/subscribe')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ endpoint: validSubPayload.endpoint });
    expect(stealDelete.status).toBe(403);
  });

  it('returns 404 when subscribing to a non-existent matchId', async () => {
    const { bundle } = buildTestHarness();
    const alice = await signupUser(bundle.app, 'nomatch@example.com', 'Alice');

    const res = await request(bundle.app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ ...validSubPayload, matchId: 'unknown-match' });
    expect(res.status).toBe(404);
  });

  it('deduplicates duplicate wicket events durably, ignores retired_hurt, and marks sent only after acceptance', async () => {
    const pushRepo = new InMemoryPushSubscriptionRepository();
    const jobRepo = new InMemoryPushJobRepository();
    await pushRepo.upsertForUser({
      userId: 'u1',
      matchId: 'match-demo-uuid',
      endpoint: 'https://push.example.com/u1',
      p256dh: 'BOr4c7k6aExamplePublicKeyValue1234567890abcdef',
      auth: 'authSecret123456',
      enabled: true,
    });
    const sendNotification = vi.fn(async () => undefined);
    const service = new PushNotificationService(pushRepo, jobRepo, TEST_VAPID, {
      sendNotification,
    });

    // Non-wicket and retired_hurt create zero jobs
    expect(
      await service.dispatchForDelivery(
        makeBall({ seq: 1, isWicket: false, wicketType: null }),
        'demo',
      ),
    ).toMatchObject({ claimed: 0, sent: 0 });
    expect(
      await service.dispatchForDelivery(
        makeBall({ seq: 2, isWicket: true, wicketType: 'retired_hurt' }),
        'demo',
      ),
    ).toMatchObject({ claimed: 0, sent: 0 });
    expect(jobRepo.jobs).toHaveLength(0);

    // Real wicket creates 1 job and delivers once
    const wicketBall = makeBall({
      seq: 3,
      isWicket: true,
      wicketType: 'caught',
      dismissedBatter: 'V. Nair',
      bowler: 'R. Patel',
    });
    const first = await service.dispatchForDelivery(wicketBall, 'demo');
    expect(first).toEqual({ claimed: 1, sent: 1, removed: 0, retried: 0, failed: 0 });
    expect(jobRepo.jobs).toHaveLength(1);
    expect(jobRepo.jobs[0]?.status).toBe('sent');
    expect(jobRepo.jobs[0]?.sentAt).not.toBeNull();

    // Duplicate delivery event for same (matchId, seq, 'wicket') is rejected by unique constraint
    const duplicate = await service.dispatchForDelivery(wicketBall, 'demo');
    expect(duplicate).toEqual({ claimed: 0, sent: 0, removed: 0, retried: 0, failed: 0 });
    expect(sendNotification).toHaveBeenCalledTimes(1);

    const firstCall = sendNotification.mock.calls[0] as unknown as [StoredPushSubscription, string];
    const parsed = JSON.parse(firstCall[1]) as {
      title: string;
      body: string;
      url: string;
      seq: number;
    };
    expect(parsed.title).toContain('WICKET');
    expect(parsed.body).toContain('V. Nair');
    expect(parsed.body).toContain('R. Patel');
    expect(parsed.url).toBe('/match/demo');
    expect(parsed.seq).toBe(3);
  });

  it('prevents two concurrent workers from independently sending the same logical notification', async () => {
    const pushRepo = new InMemoryPushSubscriptionRepository();
    const jobRepo = new InMemoryPushJobRepository();
    await pushRepo.upsertForUser({
      userId: 'u1',
      matchId: 'match-demo-uuid',
      endpoint: 'https://push.example.com/concurrent-user',
      p256dh: 'BOr4c7k6aExamplePublicKeyValue1234567890abcdef',
      auth: 'authSecret123456',
      enabled: true,
    });

    const sendNotification = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
    const workerA = new PushNotificationService(
      pushRepo,
      jobRepo,
      TEST_VAPID,
      { sendNotification },
      { workerId: 'worker-a' },
    );
    const workerB = new PushNotificationService(
      pushRepo,
      jobRepo,
      TEST_VAPID,
      { sendNotification },
      { workerId: 'worker-b' },
    );

    const wicket = makeBall({ seq: 42 });
    await workerA.enqueueWicketJob(wicket, 'demo');

    const [resA, resB] = await Promise.all([workerA.processPending(), workerB.processPending()]);
    expect(resA.claimed + resB.claimed).toBe(1);
    expect(resA.sent + resB.sent).toBe(1);
    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(jobRepo.jobs[0]?.status).toBe('sent');
  });

  it('deduplicates across two independent API instances sharing the same database repositories', async () => {
    const userRepo = new InMemoryUserRepository();
    const simRepo = new InMemorySimulatorRepository();
    const simLock = new InMemorySimulatorLock();
    const outboxRepo = new InMemoryOutboxRepository();
    const pushRepo = new InMemoryPushSubscriptionRepository();
    const pushJobRepo = new InMemoryPushJobRepository();

    const demoMatch = await simRepo.createMatch({
      slug: 'demo',
      name: 'Demo Match',
      homeTeam: 'Mumbai',
      awayTeam: 'Bengaluru',
      oversPerInnings: 20,
      maxWickets: 10,
    });

    await pushRepo.upsertForUser({
      userId: 'u-multi',
      matchId: demoMatch.id,
      endpoint: 'https://push.example.com/multi-instance-device',
      p256dh: 'BOr4c7k6aExamplePublicKeyValue1234567890abcdef',
      auth: 'authSecret123456',
      enabled: true,
    });

    const sharedSender: PushSender = {
      sendNotification: vi.fn(async () => undefined),
    };

    const instance1 = createAppBundle(TEST_ENV, {
      userRepository: userRepo,
      simulatorRepository: simRepo,
      simulatorLock: simLock,
      outboxRepository: outboxRepo,
      pushRepository: pushRepo,
      pushJobRepository: pushJobRepo,
      pushSender: sharedSender,
    });
    const instance2 = createAppBundle(TEST_ENV, {
      userRepository: userRepo,
      simulatorRepository: simRepo,
      simulatorLock: simLock,
      outboxRepository: outboxRepo,
      pushRepository: pushRepo,
      pushJobRepository: pushJobRepo,
      pushSender: sharedSender,
    });

    const wicket = makeBall({ matchId: demoMatch.id, seq: 7 });
    const [r1, r2] = await Promise.all([
      instance1.pushService?.dispatchForDelivery(wicket, 'demo'),
      instance2.pushService?.dispatchForDelivery(wicket, 'demo'),
    ]);

    expect((r1?.sent ?? 0) + (r2?.sent ?? 0)).toBe(1);
    expect(sharedSender.sendNotification).toHaveBeenCalledTimes(1);
    expect(pushJobRepo.jobs).toHaveLength(1);
    expect(pushJobRepo.jobs[0]?.status).toBe('sent');
  });

  it('recovers crashed worker leases, fences stale workers, and fails expired jobs over maxAttempts', async () => {
    const pushRepo = new InMemoryPushSubscriptionRepository();
    const jobRepo = new InMemoryPushJobRepository();
    await pushRepo.upsertForUser({
      userId: 'u-crash',
      matchId: 'match-demo-uuid',
      endpoint: 'https://push.example.com/crash-device',
      p256dh: 'BOr4c7k6aExamplePublicKeyValue1234567890abcdef',
      auth: 'authSecret123456',
      enabled: true,
    });

    const t0 = new Date('2026-12-23T10:00:00.000Z');
    await jobRepo.enqueueJob({
      matchId: 'match-demo-uuid',
      seq: 55,
      notificationType: 'wicket',
      payload: {
        title: 'Krikbuzz Live — WICKET!',
        body: 'Test wicket',
        matchId: 'match-demo-uuid',
        url: '/match/demo',
        seq: 55,
        timestamp: t0.toISOString(),
      },
      maxAttempts: 2,
    });

    // Worker A claims job and crashes before completing (lease expires in 5s).
    const claimedA = await jobRepo.claimNextJobs({
      workerId: 'crashed-worker-a',
      limit: 10,
      leaseDurationMs: 5_000,
      now: t0,
    });
    expect(claimedA).toHaveLength(1);
    expect(jobRepo.jobs[0]?.status).toBe('processing');

    // Before lease expiry, Worker B cannot steal it.
    const tooEarly = await jobRepo.claimNextJobs({
      workerId: 'worker-b',
      limit: 10,
      leaseDurationMs: 5_000,
      now: new Date(t0.getTime() + 4_000),
    });
    expect(tooEarly).toHaveLength(0);

    // After lease expiry, Worker B reclaims and succeeds; stale Worker A is fenced out.
    const sendNotification = vi.fn(async () => undefined);
    const workerB = new PushNotificationService(
      pushRepo,
      jobRepo,
      TEST_VAPID,
      { sendNotification },
      { workerId: 'worker-b', leaseDurationMs: 5_000, maxAttempts: 2 },
    );
    const recovered = await workerB.processPending(new Date(t0.getTime() + 6_000));
    expect(recovered).toEqual({ claimed: 1, sent: 1, removed: 0, retried: 0, failed: 0 });
    expect(jobRepo.jobs[0]?.status).toBe('sent');
    expect(await jobRepo.markFailed(claimedA[0]?.id ?? '', 'crashed-worker-a', 'stale')).toBe(
      false,
    );

    // Also verify a job crashed at maxAttempts is marked failed instead of looping forever.
    await jobRepo.enqueueJob({
      matchId: 'match-demo-uuid',
      seq: 56,
      notificationType: 'wicket',
      payload: { seq: 56 },
      maxAttempts: 1,
    });
    await jobRepo.claimNextJobs({
      workerId: 'crashed-max',
      limit: 10,
      leaseDurationMs: 5_000,
      now: t0,
    });
    const afterExpiry = await workerB.processPending(new Date(t0.getTime() + 6_000));
    expect(afterExpiry.claimed).toBe(0);
    expect(jobRepo.jobs.find((j) => j.seq === 56)?.status).toBe('failed');
  });

  it('retries temporary provider failures without marking sent early, skips already-delivered devices, and removes expired (410) devices', async () => {
    const pushRepo = new InMemoryPushSubscriptionRepository();
    const jobRepo = new InMemoryPushJobRepository();
    const goodSub = await pushRepo.upsertForUser({
      userId: 'u-good',
      matchId: 'match-demo-uuid',
      endpoint: 'https://push.example.com/good',
      p256dh: 'BOr4c7k6aExamplePublicKeyValue1234567890abcdef',
      auth: 'authSecret123456',
      enabled: true,
    });
    await pushRepo.upsertForUser({
      userId: 'u-expired',
      matchId: 'match-demo-uuid',
      endpoint: 'https://push.example.com/expired',
      p256dh: 'BOr4c7k6aExamplePublicKeyValue1234567890abcdef',
      auth: 'authSecret123456',
      enabled: true,
    });
    await pushRepo.upsertForUser({
      userId: 'u-flaky',
      matchId: 'match-demo-uuid',
      endpoint: 'https://push.example.com/flaky',
      p256dh: 'BOr4c7k6aExamplePublicKeyValue1234567890abcdef',
      auth: 'authSecret123456',
      enabled: true,
    });

    let goodCount = 0;
    let flakyAttempts = 0;
    const sender: PushSender = {
      sendNotification: vi.fn(async (sub) => {
        if (sub.endpoint.endsWith('/good')) {
          goodCount += 1;
          return;
        }
        if (sub.endpoint.endsWith('/expired')) {
          throw Object.assign(new Error('Gone'), { statusCode: 410 });
        }
        flakyAttempts += 1;
        if (flakyAttempts === 1) {
          throw new Error('Temporary 503');
        }
      }),
    };

    const service = new PushNotificationService(pushRepo, jobRepo, TEST_VAPID, sender, {
      maxAttempts: 3,
      backoffBaseMs: 1_000,
      backoffMaxMs: 5_000,
    });

    const t0 = new Date('2026-12-23T11:00:00.000Z');
    const attempt1 = await service.dispatchForDelivery(makeBall({ seq: 10 }), 'demo', t0);
    expect(attempt1).toEqual({ claimed: 1, sent: 1, removed: 1, retried: 1, failed: 0 });
    expect(jobRepo.jobs[0]?.status).toBe('pending');
    expect(jobRepo.jobs[0]?.sentAt).toBeNull();
    expect(jobRepo.jobs[0]?.deliveredSubscriptionIds).toContain(goodSub.id);
    expect(pushRepo.rows.some((r) => r.endpoint.endsWith('/expired'))).toBe(false);

    // Retry after backoff window: good device is NOT re-sent; flaky device succeeds and job marks sent.
    const attempt2 = await service.processPending(new Date(t0.getTime() + 10_000));
    expect(attempt2).toEqual({ claimed: 1, sent: 1, removed: 0, retried: 0, failed: 0 });
    expect(goodCount).toBe(1);
    expect(flakyAttempts).toBe(2);
    expect(jobRepo.jobs[0]?.status).toBe('sent');
    expect(jobRepo.jobs[0]?.sentAt).not.toBeNull();
  });

  it('transitions job to failed when provider keeps failing past maxAttempts', async () => {
    const pushRepo = new InMemoryPushSubscriptionRepository();
    const jobRepo = new InMemoryPushJobRepository();
    await pushRepo.upsertForUser({
      userId: 'u-down',
      matchId: 'match-demo-uuid',
      endpoint: 'https://push.example.com/down',
      p256dh: 'BOr4c7k6aExamplePublicKeyValue1234567890abcdef',
      auth: 'authSecret123456',
      enabled: true,
    });

    const service = new PushNotificationService(
      pushRepo,
      jobRepo,
      TEST_VAPID,
      {
        sendNotification: vi.fn(async () => {
          throw new Error('Gateway timeout');
        }),
      },
      { maxAttempts: 2, backoffBaseMs: 500 },
    );

    const t0 = new Date('2026-12-23T12:00:00.000Z');
    const a1 = await service.dispatchForDelivery(makeBall({ seq: 99 }), 'demo', t0);
    expect(a1.retried).toBe(1);
    expect(jobRepo.jobs[0]?.status).toBe('pending');

    const a2 = await service.processPending(new Date(t0.getTime() + 5_000));
    expect(a2.failed).toBe(1);
    expect(jobRepo.jobs[0]?.status).toBe('failed');
    expect(jobRepo.jobs[0]?.sentAt).toBeNull();
  });

  it('keeps simulator delivery persistence non-blocked even when push sender fails', async () => {
    const userRepo = new InMemoryUserRepository();
    const simRepo = new InMemorySimulatorRepository();
    const simLock = new InMemorySimulatorLock();
    const outboxRepo = new InMemoryOutboxRepository();
    const pushRepo = new InMemoryPushSubscriptionRepository();
    const pushJobRepo = new InMemoryPushJobRepository();

    const demoMatch = await simRepo.createMatch({
      slug: 'demo',
      name: 'Demo Match',
      homeTeam: 'Mumbai',
      awayTeam: 'Bengaluru',
      oversPerInnings: 20,
      maxWickets: 10,
    });

    await pushRepo.upsertForUser({
      userId: 'u1',
      matchId: demoMatch.id,
      endpoint: 'https://push.example.com/failing',
      p256dh: 'BOr4c7k6aExamplePublicKeyValue1234567890abcdef',
      auth: 'authSecret123456',
      enabled: true,
    });

    const failingSender: PushSender = {
      sendNotification: vi.fn(async () => {
        throw new Error('Push gateway down');
      }),
    };

    const bundle = createAppBundle(TEST_ENV, {
      userRepository: userRepo,
      simulatorRepository: simRepo,
      simulatorLock: simLock,
      outboxRepository: outboxRepo,
      pushRepository: pushRepo,
      pushJobRepository: pushJobRepo,
      pushSender: failingSender,
    });

    const sim = bundle.simulatorService;
    expect(sim).not.toBeNull();
    if (!sim) throw new Error('Expected simulatorService to be initialized');
    const res = await sim.stepMatch(demoMatch.id, { count: 6, seed: 'non-blocking-push' });
    expect(res.deliveries.length).toBe(6);
  });

  it('rejects stale deleted-user JWT sessions with 401 SESSION_INVALID instead of 500 FK error', async () => {
    const userRepo = new InMemoryUserRepository();
    const simRepo = new InMemorySimulatorRepository();
    const simLock = new InMemorySimulatorLock();
    const outboxRepo = new InMemoryOutboxRepository();
    const pushRepo = new InMemoryPushSubscriptionRepository();
    const pushJobRepo = new InMemoryPushJobRepository();

    const bundle = createAppBundle(TEST_ENV, {
      userRepository: userRepo,
      simulatorRepository: simRepo,
      simulatorLock: simLock,
      outboxRepository: outboxRepo,
      pushRepository: pushRepo,
      pushJobRepository: pushJobRepo,
      pushSender: { sendNotification: vi.fn(async () => undefined) },
    });

    const signup = await request(bundle.app)
      .post('/api/auth/signup')
      .send({
        name: 'Deleted Fan',
        email: 'deleted-fan@example.com',
        password: 'StrongPassword123!',
      })
      .expect(201);

    // Simulate a DB reset where the signed JWT cookie still exists, but the user row is gone.
    vi.spyOn(userRepo, 'findById').mockResolvedValue(null);

    const statusRes = await request(bundle.app)
      .get('/api/push/status?matchId=demo')
      .set('Authorization', `Bearer ${signup.body.token as string}`)
      .expect(401);
    expect(statusRes.body.error.code).toBe('SESSION_INVALID');

    const subRes = await request(bundle.app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${signup.body.token as string}`)
      .send({
        matchId: 'demo',
        endpoint: 'https://fcm.googleapis.com/fcm/send/stale-session-test',
        keys: {
          p256dh: 'BOr4c7k6aExamplePublicKeyValue1234567890abcdef',
          auth: 'authSecret123456',
        },
      })
      .expect(401);
    expect(subRes.body.error.code).toBe('SESSION_INVALID');
    expect(subRes.body.error.message).toMatch(/log in again/i);
  });

  it('allows guest wicket push subscriptions with HttpOnly cookie isolation, dedup, delivery, and seamless login claim', async () => {
    const userRepo = new InMemoryUserRepository();
    const simRepo = new InMemorySimulatorRepository();
    const simLock = new InMemorySimulatorLock();
    const outboxRepo = new InMemoryOutboxRepository();
    const pushRepo = new InMemoryPushSubscriptionRepository();
    const pushJobRepo = new InMemoryPushJobRepository();
    const sendNotification = vi.fn(async () => undefined);

    const bundle = createAppBundle(TEST_ENV, {
      userRepository: userRepo,
      simulatorRepository: simRepo,
      simulatorLock: simLock,
      outboxRepository: outboxRepo,
      pushRepository: pushRepo,
      pushJobRepository: pushJobRepo,
      pushSender: { sendNotification },
    });

    const demo = await simRepo.createMatch({ slug: 'demo', oversPerInnings: 2, maxWickets: 10 });
    const endpoint = 'https://fcm.googleapis.com/fcm/send/guest-device-endpoint-1';
    const payload = {
      matchId: 'demo',
      endpoint,
      keys: { p256dh: 'BOr4c7k6aExamplePublicKeyValue1234567890abcdef', auth: 'authSecret123456' },
    };

    // 1. Guest checks status -> configured:true, subscribedCount:0
    const initialStatus = await request(bundle.app).get('/api/push/guest/status').expect(200);
    expect(initialStatus.body).toMatchObject({ configured: true, subscribedCount: 0 });

    // 2. Guest subscribes -> 201 + HttpOnly guest cookie
    const guestAgent = request.agent(bundle.app);
    const sub1 = await guestAgent.post('/api/push/guest/subscribe').send(payload).expect(201);
    expect(sub1.body.subscription.enabled).toBe(true);
    const setCookieHeader = String(sub1.headers['set-cookie'] ?? '');
    expect(setCookieHeader).toContain('krikbuzz_push_guest=');
    expect(setCookieHeader).toContain('HttpOnly');

    // 3. Duplicate guest subscribe updates in place (count remains 1)
    await guestAgent.post('/api/push/guest/subscribe').send(payload).expect(201);
    expect(pushRepo.rows).toHaveLength(1);
    const afterSubStatus = await guestAgent.get('/api/push/guest/status').expect(200);
    expect(afterSubStatus.body.subscribedCount).toBe(1);

    // 4. Another guest WITHOUT matching cookie cannot hijack or delete (403)
    const otherGuest = request.agent(bundle.app);
    await otherGuest.post('/api/push/guest/subscribe').send(payload).expect(403);
    await otherGuest.delete('/api/push/guest/subscribe').send({ endpoint }).expect(403);

    // 5. Controlled demo wicket delivers to guest subscription (exactly once)
    const wicketBall = makeBall({
      matchId: demo.id,
      seq: 11,
      isWicket: true,
      wicketType: 'bowled',
    });
    const dispatchRes = await bundle.pushService?.dispatchForDelivery(wicketBall, 'demo');
    expect(dispatchRes).toMatchObject({ claimed: 1, sent: 1 });
    expect(sendNotification).toHaveBeenCalledTimes(1);

    // 6. Guest later logs in and claims the existing subscription (zero duplicates!)
    const signup = await guestAgent
      .post('/api/auth/signup')
      .send({ name: 'Claiming Fan', email: 'claim@example.com', password: 'StrongPassword123!' })
      .expect(201);
    await guestAgent
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${signup.body.token as string}`)
      .send(payload)
      .expect(201);
    expect(pushRepo.rows).toHaveLength(1);
    expect(pushRepo.rows[0]?.userId).toBe(signup.body.user.id);
    expect(pushRepo.rows[0]?.guestTokenHash).toBeNull();
  });
});
