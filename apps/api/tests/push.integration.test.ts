import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAppBundle } from '../src/app.js';
import { getEnv } from '../src/config/env.js';
import type {
  PushSubscriptionRepository,
  StoredPushSubscription,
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
    if (existing && existing.userId !== input.userId) {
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
      userId: input.userId,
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

  async deleteByEndpoint(endpoint: string): Promise<void> {
    const idx = this.rows.findIndex((r) => r.endpoint === endpoint);
    if (idx !== -1) this.rows.splice(idx, 1);
  }

  async listByUser(userId: string): Promise<StoredPushSubscription[]> {
    return this.rows.filter((r) => r.userId === userId);
  }

  async listActiveForMatch(matchId: string): Promise<StoredPushSubscription[]> {
    return this.rows.filter((r) => r.enabled && (r.matchId === matchId || r.matchId === null));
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
    pushSender,
  });

  return { bundle, simRepo, pushRepo, pushSender, sent };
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

describe('Phase 9 — Wicket Push Notifications API & Service', () => {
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

    // Duplicate endpoint from same user updates instead of duplicating.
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

  it('sends verified wicket payloads, ignores retired_hurt, and deduplicates (matchId, seq)', async () => {
    const pushRepo = new InMemoryPushSubscriptionRepository();
    await pushRepo.upsertForUser({
      userId: 'u1',
      matchId: 'match-demo-uuid',
      endpoint: 'https://push.example.com/u1',
      p256dh: 'BOr4c7k6aExamplePublicKeyValue1234567890abcdef',
      auth: 'authSecret123456',
      enabled: true,
    });
    const sendNotification = vi.fn(async () => undefined);
    const service = new PushNotificationService(
      pushRepo,
      {
        publicKey: TEST_ENV.VAPID_PUBLIC_KEY,
        privateKey: TEST_ENV.VAPID_PRIVATE_KEY,
        subject: TEST_ENV.VAPID_SUBJECT,
      },
      { sendNotification },
    );

    // Non-wicket ignored
    const nonWicket = await service.dispatchForDelivery(
      makeBall({ seq: 1, isWicket: false, wicketType: null }),
      'demo',
    );
    expect(nonWicket).toEqual({ sent: 0, removed: 0, failed: 0 });

    // retired_hurt ignored (non-dismissal)
    const retired = await service.dispatchForDelivery(
      makeBall({ seq: 2, isWicket: true, wicketType: 'retired_hurt' }),
      'demo',
    );
    expect(retired).toEqual({ sent: 0, removed: 0, failed: 0 });

    // Real wicket sent with verified batter/bowler info
    const wicketBall = makeBall({
      seq: 3,
      isWicket: true,
      wicketType: 'caught',
      dismissedBatter: 'V. Nair',
      bowler: 'R. Patel',
    });
    const firstSend = await service.dispatchForDelivery(wicketBall, 'demo');
    expect(firstSend).toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(sendNotification).toHaveBeenCalledTimes(1);
    const firstCall = sendNotification.mock.calls[0] as unknown as [StoredPushSubscription, string];
    const parsedPayload = JSON.parse(firstCall[1]) as {
      title: string;
      body: string;
      url: string;
      seq: number;
      matchId: string;
    };
    expect(parsedPayload.title).toContain('WICKET');
    expect(parsedPayload.body).toContain('V. Nair');
    expect(parsedPayload.body).toContain('R. Patel');
    expect(parsedPayload.url).toBe('/match/demo');
    expect(parsedPayload.seq).toBe(3);

    // Duplicate (matchId, seq) suppressed
    const duplicate = await service.dispatchForDelivery(wicketBall, 'demo');
    expect(duplicate).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it('removes expired subscriptions (410/404) and retries transient errors within bound', async () => {
    const pushRepo = new InMemoryPushSubscriptionRepository();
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

    let flakyAttempts = 0;
    const sender: PushSender = {
      sendNotification: vi.fn(async (sub) => {
        if (sub.endpoint.endsWith('/expired')) {
          const err = Object.assign(new Error('Gone'), { statusCode: 410 });
          throw err;
        }
        flakyAttempts += 1;
        if (flakyAttempts === 1) {
          throw new Error('Temporary 503');
        }
      }),
    };

    const service = new PushNotificationService(
      pushRepo,
      {
        publicKey: TEST_ENV.VAPID_PUBLIC_KEY,
        privateKey: TEST_ENV.VAPID_PRIVATE_KEY,
        subject: TEST_ENV.VAPID_SUBJECT,
      },
      sender,
      { maxAttempts: 2 },
    );

    const outcome = await service.dispatchForDelivery(makeBall({ seq: 10 }), 'demo');
    expect(outcome).toEqual({ sent: 1, removed: 1, failed: 0 });
    expect(flakyAttempts).toBe(2);
    expect(pushRepo.rows.some((r) => r.endpoint.endsWith('/expired'))).toBe(false);
    expect(pushRepo.rows.some((r) => r.endpoint.endsWith('/flaky'))).toBe(true);
  });

  it('keeps simulator delivery persistence non-blocked even when push sender fails', async () => {
    const userRepo = new InMemoryUserRepository();
    const simRepo = new InMemorySimulatorRepository();
    const simLock = new InMemorySimulatorLock();
    const outboxRepo = new InMemoryOutboxRepository();
    const pushRepo = new InMemoryPushSubscriptionRepository();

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
      pushSender: failingSender,
    });

    // Simulate a few deliveries; none may throw even if push rejects.
    const sim = bundle.simulatorService;
    expect(sim).not.toBeNull();
    if (!sim) throw new Error('Expected simulatorService to be initialized');
    const res = await sim.stepMatch(demoMatch.id, { count: 6, seed: 'non-blocking-push' });
    expect(res.deliveries.length).toBe(6);
  });
});
