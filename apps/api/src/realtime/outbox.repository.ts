import type { PrismaClient } from '@prisma/client';
import { ballBroadcastEventSchema, type BallBroadcastEvent } from '@krikbuzz/shared';

export interface PendingOutboxRecord {
  readonly id: string;
  readonly matchId: string;
  readonly seq: number;
  readonly eventType: string;
  readonly payload: BallBroadcastEvent;
  readonly attempts: number;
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
      orderBy: [{ matchId: 'asc' }, { seq: 'asc' }],
      take: limit,
    });

    const valid: PendingOutboxRecord[] = [];
    for (const row of rows) {
      const parsed = ballBroadcastEventSchema.safeParse(row.payload);
      if (parsed.success) {
        valid.push({
          id: row.id,
          matchId: row.matchId,
          seq: row.seq,
          eventType: row.eventType,
          payload: parsed.data,
          attempts: row.attempts,
        });
      } else {
        await this.markFailed(row.id, row.attempts + 1, 'Invalid outbox payload schema.');
      }
    }
    return valid;
  }

  async countPending(): Promise<number> {
    return this.prisma.outboxEvent.count({ where: { status: 'pending' } });
  }

  async markPublished(id: string): Promise<void> {
    await this.prisma.outboxEvent.update({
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
    await this.prisma.outboxEvent.update({
      where: { id },
      data: {
        attempts,
        nextAttemptAt,
        lastError: errorMessage.slice(0, 500),
      },
    });
  }

  async markFailed(id: string, attempts: number, errorMessage: string): Promise<void> {
    await this.prisma.outboxEvent.update({
      where: { id },
      data: {
        status: 'failed',
        attempts,
        lastError: errorMessage.slice(0, 500),
      },
    });
  }
}
