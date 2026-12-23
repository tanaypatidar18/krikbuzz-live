import type { Prisma, PrismaClient } from '@prisma/client';

export type PushJobStatusValue = 'pending' | 'processing' | 'sent' | 'failed';

export interface StoredPushNotificationJob {
  readonly id: string;
  readonly matchId: string;
  readonly seq: number;
  readonly notificationType: string;
  readonly payload: unknown;
  readonly status: PushJobStatusValue;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly workerId: string | null;
  readonly leaseExpiresAt: Date | null;
  readonly nextAttemptAt: Date;
  readonly lastError: string | null;
  readonly deliveredSubscriptionIds: readonly string[];
  readonly sentAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface EnqueuePushJobInput {
  readonly matchId: string;
  readonly seq: number;
  readonly notificationType: string;
  readonly payload: unknown;
  readonly maxAttempts: number;
}

export interface ClaimPushJobsInput {
  readonly workerId: string;
  readonly limit: number;
  readonly leaseDurationMs: number;
  readonly now?: Date;
}

export interface PushJobRepository {
  enqueueJob(input: EnqueuePushJobInput): Promise<{ readonly created: boolean }>;
  claimNextJobs(input: ClaimPushJobsInput): Promise<StoredPushNotificationJob[]>;
  recordDeliveredSubscription(
    jobId: string,
    workerId: string,
    subscriptionId: string,
  ): Promise<void>;
  markSent(jobId: string, workerId: string): Promise<boolean>;
  scheduleRetry(
    jobId: string,
    workerId: string,
    nextAttemptAt: Date,
    errorMessage: string,
  ): Promise<boolean>;
  markFailed(jobId: string, workerId: string, errorMessage: string): Promise<boolean>;
}

interface RawPushJobRow {
  id: string;
  match_id: string;
  seq: number;
  notification_type: string;
  payload: unknown;
  status: PushJobStatusValue;
  attempts: number;
  max_attempts: number;
  worker_id: string | null;
  lease_expires_at: Date | null;
  next_attempt_at: Date;
  last_error: string | null;
  delivered_subscription_ids: string[];
  sent_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function mapRawRow(row: RawPushJobRow): StoredPushNotificationJob {
  return {
    id: row.id,
    matchId: row.match_id,
    seq: row.seq,
    notificationType: row.notification_type,
    payload: row.payload,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    workerId: row.worker_id,
    leaseExpiresAt: row.lease_expires_at,
    nextAttemptAt: row.next_attempt_at,
    lastError: row.last_error,
    deliveredSubscriptionIds: row.delivered_subscription_ids ?? [],
    sentAt: row.sent_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * PostgreSQL-backed durable push notification job queue.
 * - `UNIQUE(match_id, seq, notification_type)` enforces cross-instance deduplication.
 * - `FOR UPDATE SKIP LOCKED` guarantees two concurrent API instances never claim the same job.
 * - Expired `processing` leases are safely reclaimed on crash recovery (bounded by `max_attempts`).
 * - Completion/retry updates guard `worker_id` so expired zombie workers cannot overwrite state.
 */
export class PrismaPushJobRepository implements PushJobRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async enqueueJob(input: EnqueuePushJobInput): Promise<{ readonly created: boolean }> {
    const result = await this.prisma.pushNotificationJob.createMany({
      data: [
        {
          matchId: input.matchId,
          seq: input.seq,
          notificationType: input.notificationType,
          payload: input.payload as Prisma.InputJsonValue,
          status: 'pending',
          maxAttempts: input.maxAttempts,
          nextAttemptAt: new Date(),
        },
      ],
      skipDuplicates: true,
    });
    return { created: result.count > 0 };
  }

  async claimNextJobs(input: ClaimPushJobsInput): Promise<StoredPushNotificationJob[]> {
    const now = input.now ?? new Date();
    const leaseExpiresAt = new Date(now.getTime() + input.leaseDurationMs);

    // Fail any crashed processing jobs whose lease expired after exhausting max attempts.
    await this.prisma.$executeRaw`
      UPDATE "public"."push_notification_jobs"
      SET
        status = 'failed',
        last_error = COALESCE(last_error, 'Worker lease expired after max attempts.'),
        worker_id = NULL,
        lease_expires_at = NULL,
        updated_at = NOW()
      WHERE status = 'processing'
        AND lease_expires_at IS NOT NULL
        AND lease_expires_at <= ${now}
        AND attempts >= max_attempts
    `;

    const rows = await this.prisma.$queryRaw<RawPushJobRow[]>`
      WITH candidates AS (
        SELECT id
        FROM "public"."push_notification_jobs"
        WHERE (
          (status = 'pending' AND next_attempt_at <= ${now})
          OR (
            status = 'processing'
            AND lease_expires_at IS NOT NULL
            AND lease_expires_at <= ${now}
            AND attempts < max_attempts
          )
        )
        ORDER BY next_attempt_at ASC, seq ASC
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "public"."push_notification_jobs" AS j
      SET
        status = 'processing',
        worker_id = ${input.workerId},
        lease_expires_at = ${leaseExpiresAt},
        attempts = j.attempts + 1,
        updated_at = NOW()
      FROM candidates AS c
      WHERE j.id = c.id
      RETURNING
        j.id,
        j.match_id,
        j.seq,
        j.notification_type,
        j.payload,
        j.status,
        j.attempts,
        j.max_attempts,
        j.worker_id,
        j.lease_expires_at,
        j.next_attempt_at,
        j.last_error,
        j.delivered_subscription_ids,
        j.sent_at,
        j.created_at,
        j.updated_at
    `;

    return rows.map(mapRawRow);
  }

  async recordDeliveredSubscription(
    jobId: string,
    workerId: string,
    subscriptionId: string,
  ): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "public"."push_notification_jobs"
      SET
        delivered_subscription_ids = CASE
          WHEN NOT (${subscriptionId} = ANY(delivered_subscription_ids))
            THEN array_append(delivered_subscription_ids, ${subscriptionId})
          ELSE delivered_subscription_ids
        END,
        updated_at = NOW()
      WHERE id = ${jobId}::uuid
        AND status = 'processing'
        AND worker_id = ${workerId}
    `;
  }

  async markSent(jobId: string, workerId: string): Promise<boolean> {
    const updated = await this.prisma.pushNotificationJob.updateMany({
      where: {
        id: jobId,
        status: 'processing',
        workerId,
      },
      data: {
        status: 'sent',
        workerId: null,
        leaseExpiresAt: null,
        lastError: null,
        sentAt: new Date(),
      },
    });
    return updated.count > 0;
  }

  async scheduleRetry(
    jobId: string,
    workerId: string,
    nextAttemptAt: Date,
    errorMessage: string,
  ): Promise<boolean> {
    const updated = await this.prisma.pushNotificationJob.updateMany({
      where: {
        id: jobId,
        status: 'processing',
        workerId,
      },
      data: {
        status: 'pending',
        workerId: null,
        leaseExpiresAt: null,
        nextAttemptAt,
        lastError: errorMessage.slice(0, 500),
      },
    });
    return updated.count > 0;
  }

  async markFailed(jobId: string, workerId: string, errorMessage: string): Promise<boolean> {
    const updated = await this.prisma.pushNotificationJob.updateMany({
      where: {
        id: jobId,
        status: 'processing',
        workerId,
      },
      data: {
        status: 'failed',
        workerId: null,
        leaseExpiresAt: null,
        lastError: errorMessage.slice(0, 500),
      },
    });
    return updated.count > 0;
  }
}
