import type { PrismaClient } from '@prisma/client';
import { realtimeEventSchema, type RealtimeEvent } from '@krikbuzz/shared';

export interface PendingOutboxRecord {
  readonly id: string;
  readonly matchId: string;
  readonly seq: number;
  readonly eventType: string;
  readonly payload: RealtimeEvent;
  readonly attempts: number;
  readonly createdAt?: Date;
}

const OUTBOX_EVENT_PRIORITY: Readonly<Record<string, number>> = {
  ball: 0,
  prediction_result: 1,
  leaderboard_update: 2,
  prediction_update: 3,
};

/**
 * Deterministic outbox ordering comparator (NO schema migration required).
 * - Preserves per-match `seq` ordering for `ball` deliveries.
 * - Resolves identical `seq` ties (`prediction_result` vs `leaderboard_update` for
 *   the same over) deterministically by domain priority:
 *   `ball` -> `prediction_result` -> `leaderboard_update` -> `prediction_update`.
 * - Falls back to `createdAt`, `eventType`, and `id` for total determinism.
 */
export function compareOutboxRecords(a: PendingOutboxRecord, b: PendingOutboxRecord): number {
  if (a.matchId !== b.matchId) {
    return a.matchId.localeCompare(b.matchId);
  }
  if (a.seq !== b.seq) {
    return a.seq - b.seq;
  }
  const pa = OUTBOX_EVENT_PRIORITY[a.eventType] ?? 99;
  const pb = OUTBOX_EVENT_PRIORITY[b.eventType] ?? 99;
  if (pa !== pb) {
    return pa - pb;
  }
  const ta = a.createdAt ? a.createdAt.getTime() : 0;
  const tb = b.createdAt ? b.createdAt.getTime() : 0;
  if (ta !== tb) {
    return ta - tb;
  }
  if (a.eventType !== b.eventType) {
    return a.eventType.localeCompare(b.eventType);
  }
  return a.id.localeCompare(b.id);
}

export interface OutboxRepository {
  fetchPending(limit: number): Promise<PendingOutboxRecord[]>;
  countPending(): Promise<number>;
  markPublished(id: string): Promise<void>;
  scheduleRetry(
    id: string,
    attempts: number,
    nextAttemptAt: Date,
    errorMessage: string,
  ): Promise<void>;
  markFailed(id: string, attempts: number, errorMessage: string): Promise<void>;
}

export class PrismaOutboxRepository implements OutboxRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async fetchPending(limit: number): Promise<PendingOutboxRecord[]> {
    const now = new Date();
    const rows = await this.prisma.outboxEvent.findMany({
      where: {
        status: 'pending',
        nextAttemptAt: { lte: now },
      },
      orderBy: [
        { matchId: 'asc' },
        { seq: 'asc' },
        { createdAt: 'asc' },
        { eventType: 'asc' },
        { id: 'asc' },
      ],
      take: limit,
    });

    const valid: PendingOutboxRecord[] = [];
    for (const row of rows) {
      const parsed = realtimeEventSchema.safeParse(row.payload);
      if (parsed.success) {
        valid.push({
          id: row.id,
          matchId: row.matchId,
          seq: row.seq,
          eventType: row.eventType,
          payload: parsed.data,
          attempts: row.attempts,
          createdAt: row.createdAt,
        });
      } else {
        await this.markFailed(row.id, row.attempts + 1, 'Invalid outbox payload schema.');
      }
    }
    return valid.sort(compareOutboxRecords);
  }

  async countPending(): Promise<number> {
    return this.prisma.outboxEvent.count({ where: { status: 'pending' } });
  }

  async markPublished(id: string): Promise<void> {
    await this.prisma.outboxEvent.updateMany({
      where: { id },
      data: {
        status: 'published',
        publishedAt: new Date(),
        lastError: null,
      },
    });
  }

  async scheduleRetry(
    id: string,
    attempts: number,
    nextAttemptAt: Date,
    errorMessage: string,
  ): Promise<void> {
    await this.prisma.outboxEvent.updateMany({
      where: { id },
      data: {
        attempts,
        nextAttemptAt,
        lastError: errorMessage.slice(0, 500),
      },
    });
  }

  async markFailed(id: string, attempts: number, errorMessage: string): Promise<void> {
    await this.prisma.outboxEvent.updateMany({
      where: { id },
      data: {
        status: 'failed',
        attempts,
        lastError: errorMessage.slice(0, 500),
      },
    });
  }
}
