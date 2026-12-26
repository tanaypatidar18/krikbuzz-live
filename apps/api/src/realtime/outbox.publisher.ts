import type { RealtimeEvent } from '@krikbuzz/shared';
import type { OutboxRepository } from './outbox.repository.js';
import { calculateBackoffDelayMs, type RealtimeEventBus } from './realtime.bus.js';
import type { RealtimeMetrics } from './realtime.metrics.js';

export interface OutboxPublisherOptions {
  readonly batchSize?: number;
  readonly pollIntervalMs?: number;
  readonly maxAttempts?: number;
  readonly metrics?: RealtimeMetrics;
}

/**
 * Drains committed PostgreSQL outbox events and publishes them to the event bus.
 * Guarantees post-commit publishing, backoff retries, and crash recovery.
 */
export class OutboxPublisher {
  private readonly batchSize: number;
  private readonly pollIntervalMs: number;
  private readonly maxAttempts: number;
  private readonly metrics: RealtimeMetrics | undefined;
  private timer: NodeJS.Timeout | null = null;
  private draining = false;
  private needsReflush = false;
  private activeDrain: Promise<{ readonly published: number; readonly retried: number }> | null =
    null;

  constructor(
    private readonly outbox: OutboxRepository,
    private readonly bus: RealtimeEventBus,
    options: OutboxPublisherOptions = {},
  ) {
    this.batchSize = options.batchSize ?? 50;
    this.pollIntervalMs = options.pollIntervalMs ?? 250;
    this.maxAttempts = options.maxAttempts ?? 12;
    this.metrics = options.metrics;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.flush();
    }, this.pollIntervalMs);
    this.timer.unref?.();
    void this.flush();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * Low-latency post-commit fast path: publishes an event whose durable outbox
   * row has ALREADY committed to PostgreSQL, then marks the row published
   * asynchronously. If publication fails or the process crashes before marking,
   * the periodic `flush()` loop retries cleanly from PostgreSQL.
   */
  async publishCommittedNow(
    outboxId: string,
    matchId: string,
    payload: RealtimeEvent,
  ): Promise<boolean> {
    try {
      if (payload.type === 'ball') {
        await this.bus.publishBall(matchId, payload);
      } else if (this.bus.publishEvent) {
        await this.bus.publishEvent(matchId, payload);
      } else {
        return false;
      }
      if (this.metrics) {
        this.metrics.eventsPublished += 1;
      }
      void this.outbox.markPublished(outboxId).catch((error: unknown) => {
        console.warn(
          '[outbox-publisher] Post-publish markPublished deferred to fallback:',
          error instanceof Error ? error.message : 'Unknown error',
        );
      });
      return true;
    } catch (error) {
      console.warn(
        '[outbox-publisher] Direct post-commit publish failed; falling back to outbox poll:',
        error instanceof Error ? error.message : 'Unknown error',
      );
      return false;
    }
  }

  async flush(): Promise<{ readonly published: number; readonly retried: number }> {
    if (this.draining && this.activeDrain) {
      // Queue one follow-up pass so concurrent post-commit triggers are never dropped.
      this.needsReflush = true;
      return this.activeDrain;
    }

    this.draining = true;
    const run = async (): Promise<{ readonly published: number; readonly retried: number }> => {
      let published = 0;
      let retried = 0;

      try {
        do {
          this.needsReflush = false;
          const pending = await this.outbox.fetchPending(this.batchSize);

          if (pending.length === 0) {
            if (this.metrics) {
              this.metrics.outboxPendingCount = 0;
            }
            continue;
          }

          let failedInBatch = 0;
          for (const record of pending) {
            try {
              if (record.payload.type === 'ball') {
                await this.bus.publishBall(record.matchId, record.payload);
              } else if (this.bus.publishEvent) {
                await this.bus.publishEvent(record.matchId, record.payload);
              } else {
                continue;
              }
              await this.outbox.markPublished(record.id);
              published += 1;
              if (this.metrics) {
                this.metrics.eventsPublished += 1;
              }
            } catch (error) {
              failedInBatch += 1;
              const message = error instanceof Error ? error.message : 'Publish failure';
              const nextAttempts = record.attempts + 1;
              if (nextAttempts >= this.maxAttempts) {
                await this.outbox.markFailed(record.id, nextAttempts, message);
              } else {
                const delayMs = calculateBackoffDelayMs(nextAttempts, {
                  baseMs: 500,
                  maxMs: 30_000,
                });
                await this.outbox.scheduleRetry(
                  record.id,
                  nextAttempts,
                  new Date(Date.now() + delayMs),
                  message,
                );
              }
              retried += 1;
            }
          }

          if (this.metrics) {
            // Avoid an extra DB round-trip when the fetched batch drained cleanly and was below batchSize.
            if (pending.length < this.batchSize && failedInBatch === 0) {
              this.metrics.outboxPendingCount = 0;
            } else {
              this.metrics.outboxPendingCount = await this.outbox.countPending();
            }
          }
        } while (this.needsReflush);
      } catch (error) {
        console.warn(
          '[outbox-publisher] Flush cycle error:',
          error instanceof Error ? error.message : 'Unknown error',
        );
      } finally {
        this.draining = false;
        this.activeDrain = null;
      }

      return { published, retried };
    };

    this.activeDrain = run();
    return this.activeDrain;
  }
}
