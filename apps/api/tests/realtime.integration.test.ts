import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import request from 'supertest';
import { ballBroadcastEventSchema, type BallBroadcastEvent } from '@krikbuzz/shared';
import { createAppBundle } from '../src/app.js';
import { getEnv } from '../src/config/env.js';
import { OutboxPublisher } from '../src/realtime/outbox.publisher.js';
import { InMemoryEventBus, type RealtimeEventBus } from '../src/realtime/realtime.bus.js';
import { RealtimeMetrics } from '../src/realtime/realtime.metrics.js';
import { WebSocketHub } from '../src/websocket/ws.hub.js';
import {
  InMemoryOutboxRepository,
  InMemorySimulatorLock,
  InMemorySimulatorRepository,
} from './helpers/in-memory-simulator.js';

interface TestServerHandle {
  readonly baseUrl: string;
  readonly wsUrl: string;
  readonly server: Server;
  readonly hub: WebSocketHub;
  readonly bundle: ReturnType<typeof createAppBundle>;
  readonly outbox: InMemoryOutboxRepository;
  readonly repo: InMemorySimulatorRepository;
  readonly close: () => Promise<void>;
}

function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined.`);
  }
  return value;
}

const cleanupList: TestServerHandle[] = [];

async function startTestServer(options: {
  readonly bus?: RealtimeEventBus;
  readonly repo?: InMemorySimulatorRepository;
  readonly outbox?: InMemoryOutboxRepository;
  readonly allowedOrigins?: readonly string[];
}): Promise<TestServerHandle> {
  const outbox = options.outbox ?? new InMemoryOutboxRepository();
  const repo = options.repo ?? new InMemorySimulatorRepository(outbox);
  const lock = new InMemorySimulatorLock();
  const bus = options.bus ?? new InMemoryEventBus();
  const metrics = new RealtimeMetrics();

  const env = getEnv({
    NODE_ENV: 'test',
    API_PORT: '4000',
    WEB_ORIGIN: (options.allowedOrigins ?? ['http://localhost:3000']).join(','),
    JWT_SECRET: 'test-secret-key-at-least-32-characters-long',
  });

  const bundle = createAppBundle(env, {
    simulatorRepository: repo,
    simulatorLock: lock,
    outboxRepository: outbox,
    eventBus: bus,
    realtimeMetrics: metrics,
    outboxPollIntervalMs: 60_000, // Tests trigger flush explicitly for determinism.
  });

  const server = createServer(bundle.app);
  const hub = new WebSocketHub({
    server,
    simulatorRepository: repo,
    bus,
    metrics,
    allowedOrigins: options.allowedOrigins ?? ['http://localhost:3000'],
    heartbeatIntervalMs: 60_000,
    maxConnectionsPerIpPerMinute: 1000,
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  const handle: TestServerHandle = {
    baseUrl: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    server,
    hub,
    bundle,
    outbox,
    repo,
    close: async () => {
      bundle.simulatorScheduler?.stopAll();
      bundle.outboxPublisher?.stop();
      await hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  cleanupList.push(handle);
  return handle;
}

function openWsAndCollect(
  url: string,
  expectedCount: number,
  options: { readonly headers?: Record<string, string>; readonly timeoutMs?: number } = {},
): Promise<{ readonly ws: WebSocket; readonly events: Promise<BallBroadcastEvent[]> }> {
  const ws = new WebSocket(url, options.headers ? { headers: options.headers } : undefined);
  const received: BallBroadcastEvent[] = [];

  const events = new Promise<BallBroadcastEvent[]>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${expectedCount} events (got ${received.length}).`));
    }, options.timeoutMs ?? 4000);

    const onMessage = (raw: WebSocket.RawData) => {
      const text = raw.toString();
      if (text === 'pong') return;
      const parsed = ballBroadcastEventSchema.safeParse(JSON.parse(text));
      if (!parsed.success) return;
      received.push(parsed.data);
      if (received.length >= expectedCount) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(received);
      }
    };
    ws.on('message', onMessage);
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve({ ws, events }));
    ws.once('error', (err) => reject(err));
  });
}

function connectWs(url: string, headers?: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once('open', () => resolve(ws));
    ws.once('error', (err) => reject(err));
  });
}

function collectEvents(
  ws: WebSocket,
  count: number,
  timeoutMs = 4000,
): Promise<BallBroadcastEvent[]> {
  return new Promise((resolve, reject) => {
    const received: BallBroadcastEvent[] = [];
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${count} events (got ${received.length}).`));
    }, timeoutMs);

    const onMessage = (raw: WebSocket.RawData) => {
      const text = raw.toString();
      if (text === 'pong') return;
      const parsed = ballBroadcastEventSchema.safeParse(JSON.parse(text));
      if (!parsed.success) return;
      received.push(parsed.data);
      if (received.length >= count) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(received);
      }
    };
    ws.on('message', onMessage);
  });
}

async function expectUpgradeStatus(
  url: string,
  expectedStatus: number,
  origin?: string,
): Promise<void> {
  const status = await new Promise<number>((resolve, reject) => {
    const ws = new WebSocket(url, origin ? { headers: { Origin: origin } } : undefined);
    ws.once('unexpected-response', (_req, res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    ws.once('open', () => {
      ws.close();
      resolve(200);
    });
    ws.once('error', (err) => {
      if (err.message.includes(String(expectedStatus))) {
        resolve(expectedStatus);
      } else {
        reject(err);
      }
    });
  });
  expect(status).toBe(expectedStatus);
}

afterEach(async () => {
  while (cleanupList.length > 0) {
    const h = cleanupList.pop();
    if (h) await h.close();
  }
});

describe('Phase 5 — WebSocket, Replay, Outbox & Multi-Instance Integration', () => {
  it('broadcasts live deliveries in exact contract shape and cleans up disconnects', async () => {
    const srv = await startTestServer({});
    const sim = must(srv.bundle.simulatorService, 'simulatorService');
    const match = await sim.ensureDemoMatch();

    const ws = await connectWs(`${srv.wsUrl}?matchId=demo&since=0`);
    const waiting = collectEvents(ws, 3);

    await sim.stepMatch(match.id, { count: 3, seed: 'live-test' });
    await srv.bundle.outboxPublisher?.flush();

    const events = await waiting;
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
    for (const ev of events) {
      expect(ev.type).toBe('ball');
      expect(ev.matchId).toBe(match.id);
      expect(ev.innings).toBeGreaterThanOrEqual(1);
    }

    const healthBefore = await request(srv.baseUrl).get('/api/health/realtime').expect(200);
    expect(healthBefore.body.metrics.activeConnections).toBe(1);
    expect(healthBefore.body.metrics.eventsPublished).toBe(3);

    ws.close();
    await new Promise((r) => setTimeout(r, 80));

    const healthAfter = await request(srv.baseUrl).get('/api/health/realtime').expect(200);
    expect(healthAfter.body.metrics.activeConnections).toBe(0);
    expect(Object.keys(healthAfter.body.metrics.connectionsPerMatch)).toHaveLength(0);
  });

  it('replays missed balls on reconnect with no gaps or duplicates', async () => {
    const srv = await startTestServer({});
    const sim = must(srv.bundle.simulatorService, 'simulatorService');
    const match = await sim.ensureDemoMatch();

    await sim.stepMatch(match.id, { count: 5, seed: 'replay-seed' });
    await srv.bundle.outboxPublisher?.flush();

    const { ws, events: replayedPromise } = await openWsAndCollect(
      `${srv.wsUrl}?matchId=demo&since=2`,
      3,
    );
    const replayed = await replayedPromise;
    expect(replayed.map((e) => e.seq)).toEqual([3, 4, 5]);
    ws.close();
  });

  it('handles live events arriving DURING historical DB replay without gaps or duplicates (race test)', async () => {
    const outbox = new InMemoryOutboxRepository();
    const repo = new InMemorySimulatorRepository(outbox);
    const bus = new InMemoryEventBus();
    const match = await repo.ensureDemoMatch();

    // Commit initial 3 balls before client connects.
    const srv = await startTestServer({ repo, outbox, bus });
    const sim = must(srv.bundle.simulatorService, 'simulatorService');
    await sim.stepMatch(match.id, { count: 3, seed: 'race-seed' });
    await srv.bundle.outboxPublisher?.flush();

    // Wrap getBalls so the DB read pauses while balls 4 & 5 are published live!
    const origGetBalls = repo.getBalls.bind(repo);
    let intercepted = false;
    repo.getBalls = async (matchId: string, sinceSeq = 0) => {
      const snapshot = await origGetBalls(matchId, sinceSeq);
      if (!intercepted) {
        intercepted = true;
        // Simulate new deliveries arriving mid-replay.
        await sim.stepMatch(match.id, { count: 2, seed: 'race-seed' });
        await srv.bundle.outboxPublisher?.flush();
      }
      return snapshot;
    };

    const { ws, events: receivedPromise } = await openWsAndCollect(
      `${srv.wsUrl}?matchId=demo&since=0`,
      5,
    );
    const received = await receivedPromise;
    expect(received.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    ws.close();
  });

  it('deduplicates repeated bus publications of the same delivery', async () => {
    const bus = new InMemoryEventBus();
    const srv = await startTestServer({ bus });
    const sim = must(srv.bundle.simulatorService, 'simulatorService');
    const match = await sim.ensureDemoMatch();

    const ws = await connectWs(`${srv.wsUrl}?matchId=demo&since=0`);
    const received: number[] = [];
    ws.on('message', (raw) => {
      const parsed = ballBroadcastEventSchema.safeParse(JSON.parse(raw.toString()));
      if (parsed.success) received.push(parsed.data.seq);
    });

    await sim.stepMatch(match.id, { count: 1, seed: 'dup-seed' });
    await srv.bundle.outboxPublisher?.flush();

    // Re-publish the exact same event 3 more times onto the bus.
    const payload = must(srv.outbox.rows[0], 'outbox row').payload;
    if (payload.type !== 'ball') {
      throw new Error('Expected ball outbox payload.');
    }
    await bus.publishBall(match.id, payload);
    await bus.publishBall(match.id, payload);
    await bus.publishBall(match.id, payload);

    // Follow with seq 2 to verify stream stayed healthy.
    await sim.stepMatch(match.id, { count: 1, seed: 'dup-seed' });
    await srv.bundle.outboxPublisher?.flush();

    await new Promise((r) => setTimeout(r, 120));
    expect(received).toEqual([1, 2]);
    ws.close();
  });

  it('rejects malformed queries, unknown matches, and forbidden origins; keeps feed read-only', async () => {
    const srv = await startTestServer({ allowedOrigins: ['http://localhost:3000'] });
    const sim = must(srv.bundle.simulatorService, 'simulatorService');
    await sim.ensureDemoMatch();

    await expectUpgradeStatus(`${srv.wsUrl}?matchId=demo&since=-5`, 400);
    await expectUpgradeStatus(`${srv.wsUrl}?matchId=demo&since=abc`, 400);
    await expectUpgradeStatus(`${srv.wsUrl}?matchId=does-not-exist&since=0`, 404);
    await expectUpgradeStatus(`${srv.wsUrl}?matchId=demo&since=0`, 403, 'https://evil.example');

    const ws = await connectWs(`${srv.wsUrl}?matchId=demo&since=0`, {
      Origin: 'http://localhost:3000',
    });
    const pongPromise = new Promise<string>((resolve) => {
      ws.once('message', (raw) => resolve(raw.toString()));
    });
    ws.send('ping');
    expect(await pongPromise).toBe('pong');

    // Attempt unauthorized simulation command over public WS.
    ws.send(JSON.stringify({ type: 'simulate', action: 'step' }));
    await new Promise((r) => setTimeout(r, 60));

    const demoMatch = must(await srv.repo.findMatchByIdOrSlug('demo'), 'demo match');
    const balls = await srv.repo.getBalls(demoMatch.id, 0);
    expect(balls).toHaveLength(0);

    const health = await request(srv.baseUrl).get('/api/health/realtime').expect(200);
    expect(health.body.metrics.droppedMessages).toBeGreaterThanOrEqual(1);
    ws.close();
  });

  it('retains pending outbox events during transient bus outage and recovers cleanly', async () => {
    const outbox = new InMemoryOutboxRepository();
    const repo = new InMemorySimulatorRepository(outbox);
    const match = await repo.ensureDemoMatch();

    let down = true;
    const flakyBus = new InMemoryEventBus();
    const origPublish = flakyBus.publishBall.bind(flakyBus);
    flakyBus.publishBall = async (matchId: string, event: BallBroadcastEvent) => {
      if (down) {
        throw new Error('Temporary Redis disconnect');
      }
      return origPublish(matchId, event);
    };

    const metrics = new RealtimeMetrics();
    const publisher = new OutboxPublisher(outbox, flakyBus, { metrics, maxAttempts: 5 });

    // Generate 2 balls while bus is down.
    const srv = await startTestServer({ repo, outbox, bus: flakyBus });
    const sim = must(srv.bundle.simulatorService, 'simulatorService');
    await sim.stepMatch(match.id, { count: 2, seed: 'recovery' });

    // Immediate post-commit flush may already have attempted ball #1; reset nextAttemptAt
    // to verify explicit retry flush processes both pending rows cleanly.
    await new Promise((r) => setTimeout(r, 20));
    for (const row of outbox.rows) {
      row.nextAttemptAt = new Date(0);
    }
    const failedFlush = await publisher.flush();
    expect(failedFlush.retried).toBe(2);
    expect(await outbox.countPending()).toBe(2);

    // Recover bus & flush again.
    down = false;
    for (const row of outbox.rows) {
      row.nextAttemptAt = new Date(0);
    }

    const { ws, events: waiting } = await openWsAndCollect(`${srv.wsUrl}?matchId=demo&since=0`, 2);
    const okFlush = await publisher.flush();
    expect(okFlush.published).toBe(2);
    expect(await outbox.countPending()).toBe(0);

    const events = await waiting;
    expect(events.map((e) => e.seq)).toEqual([1, 2]);
    ws.close();
  });

  it('broadcasts across two independent API+WS instances sharing one event bus', async () => {
    const sharedBus = new InMemoryEventBus();
    const sharedOutbox = new InMemoryOutboxRepository();
    const sharedRepo = new InMemorySimulatorRepository(sharedOutbox);
    const match = await sharedRepo.ensureDemoMatch();

    const instanceA = await startTestServer({
      bus: sharedBus,
      repo: sharedRepo,
      outbox: sharedOutbox,
    });
    const instanceB = await startTestServer({
      bus: sharedBus,
      repo: sharedRepo,
      outbox: sharedOutbox,
    });

    const clientOnA = await connectWs(`${instanceA.wsUrl}?matchId=demo&since=0`);
    const clientOnB = await connectWs(`${instanceB.wsUrl}?matchId=demo&since=0`);
    const waitA = collectEvents(clientOnA, 3);
    const waitB = collectEvents(clientOnB, 3);

    // Commit & flush ONLY on instance A; clients on instance B must receive every event!
    const simA = must(instanceA.bundle.simulatorService, 'instanceA simulatorService');
    await simA.stepMatch(match.id, { count: 3, seed: 'multi' });
    await instanceA.bundle.outboxPublisher?.flush();

    const [eventsA, eventsB] = await Promise.all([waitA, waitB]);
    expect(eventsA.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(eventsB.map((e) => e.seq)).toEqual([1, 2, 3]);

    clientOnA.close();
    clientOnB.close();
  });
});
