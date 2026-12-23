export type RedisConnectionStatus = 'disabled' | 'connecting' | 'ready' | 'reconnecting' | 'error';

export interface LatencyPercentiles {
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly samples: number;
}

export interface RealtimeMetricsSnapshot {
  readonly activeConnections: number;
  readonly connectionsPerMatch: Readonly<Record<string, number>>;
  readonly eventsPublished: number;
  readonly eventsReceived: number;
  readonly outboxPendingCount: number;
  readonly redisStatus: RedisConnectionStatus;
  readonly redisPublisherStatus?: RedisConnectionStatus;
  readonly redisSubscriberStatus?: RedisConnectionStatus;
  readonly replayCount: number;
  readonly lastReplayDurationMs: number;
  readonly reconnectCount: number;
  readonly droppedMessages: number;
  readonly rejectedConnections: number;
  readonly latencyMs: LatencyPercentiles;
}

const MAX_LATENCY_SAMPLES = 1000;

export function computePercentile(sortedValues: readonly number[], p: number): number {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1),
  );
  return Math.round((sortedValues[idx] ?? 0) * 100) / 100;
}

export class RealtimeMetrics {
  public eventsPublished = 0;
  public eventsReceived = 0;
  public outboxPendingCount = 0;
  public redisStatus: RedisConnectionStatus = 'disabled';
  public redisPublisherStatus: RedisConnectionStatus | undefined;
  public redisSubscriberStatus: RedisConnectionStatus | undefined;
  public replayCount = 0;
  public lastReplayDurationMs = 0;
  public reconnectCount = 0;
  public droppedMessages = 0;
  public rejectedConnections = 0;

  private activeConnections = 0;
  private readonly perMatch = new Map<string, number>();
  private readonly latencies: number[] = [];

  incrementConnection(matchId: string): void {
    this.activeConnections += 1;
    this.perMatch.set(matchId, (this.perMatch.get(matchId) ?? 0) + 1);
  }

  decrementConnection(matchId: string): void {
    this.activeConnections = Math.max(0, this.activeConnections - 1);
    const next = (this.perMatch.get(matchId) ?? 1) - 1;
    if (next <= 0) {
      this.perMatch.delete(matchId);
    } else {
      this.perMatch.set(matchId, next);
    }
  }

  recordLatencyMs(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    this.latencies.push(durationMs);
    if (this.latencies.length > MAX_LATENCY_SAMPLES) {
      this.latencies.shift();
    }
  }

  snapshot(): RealtimeMetricsSnapshot {
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const connectionsPerMatch: Record<string, number> = {};
    for (const [matchId, count] of this.perMatch.entries()) {
      connectionsPerMatch[matchId] = count;
    }

    return {
      activeConnections: this.activeConnections,
      connectionsPerMatch,
      eventsPublished: this.eventsPublished,
      eventsReceived: this.eventsReceived,
      outboxPendingCount: this.outboxPendingCount,
      redisStatus: this.redisStatus,
      ...(this.redisPublisherStatus !== undefined
        ? { redisPublisherStatus: this.redisPublisherStatus }
        : {}),
      ...(this.redisSubscriberStatus !== undefined
        ? { redisSubscriberStatus: this.redisSubscriberStatus }
        : {}),
      replayCount: this.replayCount,
      lastReplayDurationMs: Math.round(this.lastReplayDurationMs * 100) / 100,
      reconnectCount: this.reconnectCount,
      droppedMessages: this.droppedMessages,
      rejectedConnections: this.rejectedConnections,
      latencyMs: {
        p50: computePercentile(sorted, 50),
        p95: computePercentile(sorted, 95),
        p99: computePercentile(sorted, 99),
        samples: sorted.length,
      },
    };
  }
}
