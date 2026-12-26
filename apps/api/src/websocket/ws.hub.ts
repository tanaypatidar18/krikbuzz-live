import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Socket } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import type { BallBroadcastEvent } from '@krikbuzz/shared';
import { toBallBroadcastEvent, type RealtimeEventBus } from '../realtime/realtime.bus.js';
import type { RealtimeMetrics } from '../realtime/realtime.metrics.js';
import type { MatchViewerPresence } from '../realtime/viewer-presence.js';
import type { SimulatorRepository } from '../simulator/simulator.repository.js';
import { ClientReplayBuffer } from './ws.client-buffer.js';
import { isOriginAllowed, parseWsUpgradeQuery } from './ws.validation.js';

export interface WsHubOptions {
  readonly server: Server;
  readonly simulatorRepository: SimulatorRepository;
  readonly bus: RealtimeEventBus;
  readonly metrics: RealtimeMetrics;
  readonly allowedOrigins: readonly string[];
  readonly viewerPresence?: MatchViewerPresence | undefined;
  readonly onViewerConnected?: ((matchId: string) => void) | undefined;
  readonly maxConnections?: number;
  readonly maxConnectionsPerIpPerMinute?: number;
  readonly heartbeatIntervalMs?: number;
  readonly maxReplayBuffer?: number;
  readonly maxBufferedAmountBytes?: number;
}

interface ClientSession {
  readonly ws: WebSocket;
  readonly matchId: string;
  readonly viewerId: string;
  readonly buffer: ClientReplayBuffer;
  isAlive: boolean;
  detached: boolean;
}

export class WebSocketHub {
  private readonly wss: WebSocketServer;
  private readonly rooms = new Map<string, Set<ClientSession>>();
  private readonly busUnsubscribers = new Map<string, () => Promise<void>>();
  private readonly upgradeHitsByIp = new Map<string, number[]>();
  private readonly maxConnections: number;
  private readonly maxConnPerIpPerMin: number;
  private readonly maxReplayBuffer: number;
  private readonly maxBufferedAmountBytes: number;
  private readonly heartbeatTimer: NodeJS.Timeout;
  private readonly onUpgradeHandler: (req: IncomingMessage, socket: Socket, head: Buffer) => void;
  private activeCount = 0;

  constructor(private readonly options: WsHubOptions) {
    this.maxConnections = options.maxConnections ?? 1000;
    this.maxConnPerIpPerMin = options.maxConnectionsPerIpPerMinute ?? 120;
    this.maxReplayBuffer = options.maxReplayBuffer ?? 500;
    this.maxBufferedAmountBytes = options.maxBufferedAmountBytes ?? 1_048_576; // 1 MiB

    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: 16 * 1024, // 16 KiB limit (public feed is read-only)
    });

    this.onUpgradeHandler = (req, socket, head) => {
      void this.handleUpgrade(req, socket, head);
    };
    this.options.server.on('upgrade', this.onUpgradeHandler);

    const heartbeatMs = options.heartbeatIntervalMs ?? 22_000;
    this.heartbeatTimer = setInterval(() => {
      this.runHeartbeat();
    }, heartbeatMs);
    this.heartbeatTimer.unref?.();
  }

  private rejectHttpUpgrade(socket: Socket, statusCode: number, reason: string): void {
    this.options.metrics.rejectedConnections += 1;
    socket.write(`HTTP/1.1 ${statusCode} ${reason}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  }

  private checkIpRateLimit(ip: string): boolean {
    const now = Date.now();
    const cutoff = now - 60_000;
    const recent = (this.upgradeHitsByIp.get(ip) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this.maxConnPerIpPerMin) {
      this.upgradeHitsByIp.set(ip, recent);
      return false;
    }
    recent.push(now);
    this.upgradeHitsByIp.set(ip, recent);
    return true;
  }

  private async handleUpgrade(req: IncomingMessage, socket: Socket, head: Buffer): Promise<void> {
    const rawUrl = req.url ?? '';
    if (!rawUrl.startsWith('/ws')) {
      return;
    }

    if (!isOriginAllowed(req.headers.origin, this.options.allowedOrigins)) {
      this.rejectHttpUpgrade(socket, 403, 'Forbidden Origin');
      return;
    }

    if (this.activeCount >= this.maxConnections) {
      this.rejectHttpUpgrade(socket, 503, 'Service Unavailable');
      return;
    }

    const clientIp = req.socket.remoteAddress ?? 'unknown';
    if (!this.checkIpRateLimit(clientIp)) {
      this.rejectHttpUpgrade(socket, 429, 'Too Many Requests');
      return;
    }

    const parsed = parseWsUpgradeQuery(rawUrl);
    if (!parsed) {
      this.rejectHttpUpgrade(socket, 400, 'Bad Request');
      return;
    }

    let match;
    try {
      match = await this.options.simulatorRepository.findMatchByIdOrSlug(parsed.matchId);
    } catch {
      this.rejectHttpUpgrade(socket, 503, 'Service Unavailable');
      return;
    }
    if (!match) {
      this.rejectHttpUpgrade(socket, 404, 'Not Found');
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      void this.attachClient(ws, match.id, match.slug, parsed.since);
    });
  }

  private sendEvent(ws: WebSocket, event: BallBroadcastEvent, recordLatency: boolean): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > this.maxBufferedAmountBytes) {
      this.options.metrics.droppedMessages += 1;
      try {
        ws.close(1013, 'Backpressure exceeded — reconnect to replay.');
      } catch {
        // Ignore rapid close race.
      }
      return;
    }
    try {
      ws.send(JSON.stringify(event));
    } catch {
      // Ignore send error on concurrently closing socket.
      return;
    }
    if (recordLatency) {
      const committedTs = Date.parse(event.timestamp);
      if (Number.isFinite(committedTs)) {
        const latency = Math.max(0, Date.now() - committedTs);
        this.options.metrics.recordLatencyMs(latency);
      }
    }
  }

  private async ensureRoomSubscription(matchId: string): Promise<void> {
    if (this.busUnsubscribers.has(matchId)) return;

    const unsubscribeBall = await this.options.bus.subscribeMatch(matchId, (event) => {
      this.options.metrics.eventsReceived += 1;
      const room = this.rooms.get(matchId);
      if (!room) return;
      for (const session of room) {
        const accepted = session.buffer.handleIncomingLiveEvent(event);
        if (!accepted && session.buffer.currentMode === 'overflow') {
          this.options.metrics.droppedMessages += 1;
          session.ws.close(1013, 'Replay buffer exceeded — reconnect.');
        }
      }
    });

    // Subscribe to non-ball match events (predictions, scoring results, leaderboard updates)
    // without passing them into the ball sequence replay buffer.
    const unsubscribeEvents = this.options.bus.subscribeEvents
      ? await this.options.bus.subscribeEvents(matchId, (event) => {
          if (event.type === 'ball') return;
          this.options.metrics.eventsReceived += 1;
          const room = this.rooms.get(matchId);
          if (!room) return;
          const payload = JSON.stringify(event);
          for (const session of room) {
            if (session.ws.readyState !== WebSocket.OPEN) continue;
            if (session.ws.bufferedAmount > this.maxBufferedAmountBytes) {
              this.options.metrics.droppedMessages += 1;
              session.ws.close(1013, 'Backpressure exceeded — reconnect to replay.');
              continue;
            }
            session.ws.send(payload);
          }
        })
      : null;

    this.busUnsubscribers.set(matchId, async () => {
      await unsubscribeBall();
      if (unsubscribeEvents) {
        await unsubscribeEvents();
      }
    });
  }

  private async attachClient(
    ws: WebSocket,
    matchId: string,
    matchSlug: string | null,
    sinceSeq: number,
  ): Promise<void> {
    const replayStart = performance.now();

    const replayState = { isReplaying: true };
    const session: ClientSession = {
      ws,
      matchId,
      viewerId: randomUUID(),
      isAlive: true,
      detached: false,
      buffer: new ClientReplayBuffer(sinceSeq, this.maxReplayBuffer, (event) => {
        this.sendEvent(ws, event, !replayState.isReplaying);
      }),
    };

    // 1. Register client in buffering mode BEFORE reading DB high-water mark.
    let room = this.rooms.get(matchId);
    if (!room) {
      room = new Set();
      this.rooms.set(matchId, room);
    }
    room.add(session);
    this.activeCount += 1;
    this.options.metrics.incrementConnection(matchId);
    if (this.options.viewerPresence) {
      void this.options.viewerPresence
        .addViewer(matchId, session.viewerId)
        .then(() => {
          this.options.onViewerConnected?.(matchId);
        })
        .catch(() => undefined);
    } else {
      this.options.onViewerConnected?.(matchId);
    }

    ws.on('pong', () => {
      session.isAlive = true;
    });

    // Public live feed is strictly read-only: ignore/reject client mutation commands.
    ws.on('message', (raw) => {
      const text = raw.toString();
      if (text === 'ping') {
        session.isAlive = true;
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send('pong');
          } catch {
            // Ignore close race.
          }
        }
        return;
      }
      if (text === 'pong') {
        session.isAlive = true;
        return;
      }
      try {
        const parsed = JSON.parse(text) as { type?: unknown };
        if (parsed && typeof parsed === 'object') {
          if (parsed.type === 'pong') {
            session.isAlive = true;
            return;
          }
          if (parsed.type === 'ping') {
            session.isAlive = true;
            if (ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(JSON.stringify({ type: 'pong', timestamp: new Date().toISOString() }));
              } catch {
                // Ignore close race.
              }
            }
            return;
          }
        }
      } catch {
        // Non-JSON mutation/noise message; fall through to drop counter.
      }
      this.options.metrics.droppedMessages += 1;
    });

    ws.on('close', () => {
      void this.detachClient(session);
    });
    ws.on('error', () => {
      void this.detachClient(session);
    });

    try {
      // 2. Ensure Redis / bus subscription is active so live events buffer during replay.
      await this.ensureRoomSubscription(matchId);

      // 3. Query committed high-water sequence and historical deliveries `(since, highWater]`.
      const [inningsRows, historicalBalls] = await Promise.all([
        this.options.simulatorRepository.getInnings(matchId),
        this.options.simulatorRepository.getBalls(matchId, sinceSeq),
      ]);

      const inningsNumberById = new Map(inningsRows.map((i) => [i.id, i.inningsNumber]));
      const highWaterSeq =
        historicalBalls.length > 0
          ? (historicalBalls[historicalBalls.length - 1]?.seq ?? sinceSeq)
          : sinceSeq;

      const replayEvents: BallBroadcastEvent[] = historicalBalls.map((ball) =>
        toBallBroadcastEvent(ball, {
          inningsNumber: inningsNumberById.get(ball.inningsId) ?? 1,
          matchSlug,
        }),
      );

      // Abort replay if the client disconnected while querying PostgreSQL.
      if (!this.rooms.get(matchId)?.has(session) || ws.readyState !== WebSocket.OPEN) {
        return;
      }

      // 4. Emit historical events ascending, drain buffered > highWater, enter live mode.
      const ok = session.buffer.completeReplay(highWaterSeq, replayEvents);
      replayState.isReplaying = false;
      if (!ok) {
        ws.close(1013, 'Replay buffer exceeded — reconnect.');
        return;
      }

      this.options.metrics.replayCount += 1;
      this.options.metrics.lastReplayDurationMs = performance.now() - replayStart;
    } catch {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.close(1011, 'Unable to initialize match replay.');
        } catch {
          // Ignore rapid close race.
        }
      }
      await this.detachClient(session);
    }
  }

  private async detachClient(session: ClientSession): Promise<void> {
    if (session.detached) return;
    session.detached = true;
    const room = this.rooms.get(session.matchId);
    if (!room || !room.has(session)) return;

    room.delete(session);
    this.activeCount = Math.max(0, this.activeCount - 1);
    this.options.metrics.decrementConnection(session.matchId);
    if (this.options.viewerPresence) {
      void this.options.viewerPresence
        .removeViewer(session.matchId, session.viewerId)
        .catch(() => undefined);
    }

    if (room.size === 0) {
      this.rooms.delete(session.matchId);
      const unsub = this.busUnsubscribers.get(session.matchId);
      if (unsub) {
        this.busUnsubscribers.delete(session.matchId);
        await unsub();
      }
    }
  }

  private pruneIpRateLimitCache(): void {
    const cutoff = Date.now() - 60_000;
    for (const [ip, hits] of this.upgradeHitsByIp.entries()) {
      const recent = hits.filter((ts) => ts > cutoff);
      if (recent.length === 0) {
        this.upgradeHitsByIp.delete(ip);
      } else {
        this.upgradeHitsByIp.set(ip, recent);
      }
    }
  }

  private runHeartbeat(): void {
    this.pruneIpRateLimitCache();
    for (const room of this.rooms.values()) {
      for (const session of room) {
        if (!session.isAlive) {
          session.ws.terminate();
          continue;
        }
        session.isAlive = false;
        if (session.ws.readyState === WebSocket.OPEN) {
          try {
            session.ws.ping();
            session.ws.send(
              JSON.stringify({ type: 'heartbeat', timestamp: new Date().toISOString() }),
            );
          } catch {
            // Ignore send error on concurrently closing socket.
          }
        }
        if (this.options.viewerPresence?.refreshViewer) {
          void this.options.viewerPresence
            .refreshViewer(session.matchId, session.viewerId)
            .catch(() => undefined);
        }
      }
    }
  }

  async close(): Promise<void> {
    clearInterval(this.heartbeatTimer);
    this.options.server.off('upgrade', this.onUpgradeHandler);

    for (const room of this.rooms.values()) {
      for (const session of room) {
        session.ws.close(1001, 'Server shutting down.');
      }
    }
    this.rooms.clear();

    for (const unsub of this.busUnsubscribers.values()) {
      await unsub();
    }
    this.busUnsubscribers.clear();

    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }
}
