import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { ballBroadcastEventSchema } from '@krikbuzz/shared';
import { createAppBundle } from '../src/app.js';
import { getEnv } from '../src/config/env.js';
import { InMemoryEventBus } from '../src/realtime/realtime.bus.js';
import { computePercentile, RealtimeMetrics } from '../src/realtime/realtime.metrics.js';
import { WebSocketHub } from '../src/websocket/ws.hub.js';
import {
  InMemoryOutboxRepository,
  InMemorySimulatorLock,
  InMemorySimulatorRepository,
} from './helpers/in-memory-simulator.js';

function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined.`);
  }
  return value;
}

function openClient(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', (err) => reject(err));
  });
}

describe('Phase 5 — 55-Client Concurrent WebSocket Load Test', () => {
  it('delivers every ball to 55 simultaneous clients under 1s with zero gaps, duplicates, or ordering errors', async () => {
    const CLIENT_COUNT = 55;
    const TOTAL_BALLS = 10;

    const outbox = new InMemoryOutboxRepository();
    const repo = new InMemorySimulatorRepository(outbox);
    const lock = new InMemorySimulatorLock();
    const bus = new InMemoryEventBus();
    const metrics = new RealtimeMetrics();

    const env = getEnv({
      NODE_ENV: 'test',
      API_PORT: '4000',
      WEB_ORIGIN: 'http://localhost:3000',
      JWT_SECRET: 'test-secret-key-at-least-32-characters-long',
    });

    const bundle = createAppBundle(env, {
      simulatorRepository: repo,
      simulatorLock: lock,
      outboxRepository: outbox,
      eventBus: bus,
      realtimeMetrics: metrics,
      outboxPollIntervalMs: 60_000,
    });

    const server = createServer(bundle.app);
    const hub = new WebSocketHub({
      server,
      simulatorRepository: repo,
      bus,
      metrics,
      allowedOrigins: ['http://localhost:3000'],
      maxConnections: 200,
      maxConnectionsPerIpPerMinute: 500,
      heartbeatIntervalMs: 60_000,
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const wsUrl = `ws://127.0.0.1:${port}/ws?matchId=demo&since=0`;

    const sim = must(bundle.simulatorService, 'simulatorService');
    const match = await sim.ensureDemoMatch();
    const memBefore = process.memoryUsage().heapUsed;

    const clients = await Promise.all(
      Array.from({ length: CLIENT_COUNT }, () => openClient(wsUrl)),
    );
    const perClientSeqs: number[][] = Array.from({ length: CLIENT_COUNT }, () => []);
    const latenciesMs: number[] = [];

    let totalReceived = 0;
    let duplicates = 0;
    let outOfOrder = 0;
    const expectedTotal = CLIENT_COUNT * TOTAL_BALLS;

    const allDone = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(`Load test timed out: received ${totalReceived}/${expectedTotal} deliveries.`),
        );
      }, 10_000);

      clients.forEach((ws, idx) => {
        const seen = new Set<number>();
        ws.on('message', (raw) => {
          const parsed = ballBroadcastEventSchema.safeParse(JSON.parse(raw.toString()));
          if (!parsed.success) return;
          const ev = parsed.data;
          const seqList = must(perClientSeqs[idx], `seqList[${idx}]`);
          const prev = seqList[seqList.length - 1] ?? 0;

          if (seen.has(ev.seq)) {
            duplicates += 1;
          }
          if (ev.seq < prev) {
            outOfOrder += 1;
          }
          seen.add(ev.seq);
          seqList.push(ev.seq);

          const latency = Math.max(0, Date.now() - Date.parse(ev.timestamp));
          latenciesMs.push(latency);
          totalReceived += 1;

          if (totalReceived >= expectedTotal) {
            clearTimeout(timer);
            resolve();
          }
        });
      });
    });

    for (let i = 0; i < TOTAL_BALLS; i += 1) {
      await sim.stepMatch(match.id, { count: 1, seed: 'load-55' });
      await bundle.outboxPublisher?.flush();
    }

    await allDone;

    // Verify reconnect replay mid-stream for 10 clients starting from since=5.
    // Attach message listeners BEFORE 'open' fires so fast synchronous replays are captured.
    const replayedCounts = await Promise.all(
      Array.from(
        { length: 10 },
        () =>
          new Promise<{ readonly ws: WebSocket; readonly seqs: number[] }>((resolve, reject) => {
            const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=5`);
            const seqs: number[] = [];
            const timer = setTimeout(() => {
              reject(new Error(`Reconnect client timed out (got ${seqs.length}/5).`));
            }, 4000);
            ws.on('message', (raw) => {
              const parsed = ballBroadcastEventSchema.safeParse(JSON.parse(raw.toString()));
              if (!parsed.success) return;
              seqs.push(parsed.data.seq);
              if (seqs.length === 5) {
                clearTimeout(timer);
                resolve({ ws, seqs });
              }
            });
            ws.once('error', (err) => {
              clearTimeout(timer);
              reject(err);
            });
          }),
      ),
    );
    const reconnectClients = replayedCounts.map((r) => r.ws);
    for (const { seqs } of replayedCounts) {
      expect(seqs).toEqual([6, 7, 8, 9, 10]);
    }

    let missing = 0;
    for (const seqList of perClientSeqs) {
      if (seqList.length !== TOTAL_BALLS) {
        missing += TOTAL_BALLS - seqList.length;
      }
    }

    const sorted = [...latenciesMs].sort((a, b) => a - b);
    const p50 = computePercentile(sorted, 50);
    const p95 = computePercentile(sorted, 95);
    const p99 = computePercentile(sorted, 99);
    const memAfter = process.memoryUsage().heapUsed;
    const heapDeltaMb = Math.round(((memAfter - memBefore) / (1024 * 1024)) * 100) / 100;

    console.info(
      `[load-test] clients=${CLIENT_COUNT} deliveries=${TOTAL_BALLS} received=${totalReceived} ` +
        `missing=${missing} duplicates=${duplicates} outOfOrder=${outOfOrder} ` +
        `p50=${p50}ms p95=${p95}ms p99=${p99}ms heapDelta=${heapDeltaMb}MB`,
    );

    expect(totalReceived).toBe(expectedTotal);
    expect(missing).toBe(0);
    expect(duplicates).toBe(0);
    expect(outOfOrder).toBe(0);
    expect(p99).toBeLessThan(1000);

    for (const ws of [...clients, ...reconnectClients]) {
      ws.close();
    }
    await hub.close();
    await bus.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
