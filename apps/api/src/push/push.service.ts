import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { sendNotification as sendWebPushNotification, setVapidDetails } from 'web-push';
import type { PushStatusResponse } from '@krikbuzz/shared';
import { calculateBackoffDelayMs } from '../realtime/realtime.bus.js';
import type { StoredBallRecord } from '../simulator/simulator.types.js';
import type { PushJobRepository } from './push.job.repository.js';
import type { PushSubscriptionRepository, StoredPushSubscription } from './push.repository.js';

export interface VapidConfig {
  readonly publicKey: string;
  readonly privateKey: string;
  readonly subject: string;
}

export interface WicketPushPayload {
  readonly title: string;
  readonly body: string;
  readonly matchId: string;
  readonly url: string;
  readonly seq: number;
  readonly timestamp: string;
}

export interface PushSender {
  sendNotification(sub: StoredPushSubscription, payloadJson: string): Promise<void>;
}

export class WebPushSender implements PushSender {
  constructor(vapid: VapidConfig) {
    setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  }

  async sendNotification(sub: StoredPushSubscription, payloadJson: string): Promise<void> {
    await sendWebPushNotification(
      {
        endpoint: sub.endpoint,
        keys: {
          p256dh: sub.p256dh,
          auth: sub.auth,
        },
      },
      payloadJson,
      { TTL: 120 },
    );
  }
}

export function isConfiguredVapid(env: {
  readonly VAPID_PUBLIC_KEY?: string | undefined;
  readonly VAPID_PRIVATE_KEY?: string | undefined;
  readonly VAPID_SUBJECT?: string | undefined;
}): VapidConfig | null {
  const pub = env.VAPID_PUBLIC_KEY?.trim();
  const priv = env.VAPID_PRIVATE_KEY?.trim();
  const subj = env.VAPID_SUBJECT?.trim();
  if (!pub || !priv || !subj) return null;
  if (/change_me|placeholder/i.test(`${pub} ${priv} ${subj}`)) return null;
  return { publicKey: pub, privateKey: priv, subject: subj };
}

function isExpiredSubscriptionError(error: unknown): boolean {
  const statusCode = (error as { statusCode?: number } | null | undefined)?.statusCode;
  return statusCode === 404 || statusCode === 410;
}

export interface PushServiceOptions {
  readonly maxAttempts?: number;
  readonly leaseDurationMs?: number;
  readonly pollIntervalMs?: number;
  readonly batchSize?: number;
  readonly workerId?: string;
  readonly backoffBaseMs?: number;
  readonly backoffMaxMs?: number;
}

export interface ProcessPushResult {
  readonly claimed: number;
  readonly sent: number;
  readonly removed: number;
  readonly retried: number;
  readonly failed: number;
}

/**
 * Durable, multi-instance-safe wicket push notification coordinator.
 *
 * Guarantees:
 * - Zero reliance on in-memory deduplication sets.
 * - Logical identity `(matchId, seq, notificationType)` enforced by PostgreSQL UNIQUE constraint.
 * - Atomic job claiming prevents two concurrent workers or API instances from sending the same job.
 * - Expired `processing` leases recover automatically after worker crashes (bounded by `maxAttempts`).
 * - Tracks delivered subscription IDs so retries after partial failures skip already-accepted devices.
 * - Marks a job `sent` ONLY after all active targets succeed or are cleaned up as expired (404/410).
 * - Never blocks simulator scoring or WebSocket broadcasting.
 */
export class PushNotificationService {
  private readonly maxAttempts: number;
  private readonly leaseDurationMs: number;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly workerId: string;
  private readonly backoffBaseMs: number;
  private readonly backoffMaxMs: number;

  private timer: NodeJS.Timeout | null = null;
  private processing = false;
  private needsRepass = false;

  constructor(
    private readonly repo: PushSubscriptionRepository,
    private readonly jobRepo: PushJobRepository,
    private readonly vapid: VapidConfig | null,
    private readonly sender: PushSender | null,
    options: PushServiceOptions = {},
  ) {
    this.maxAttempts = options.maxAttempts ?? 3;
    this.leaseDurationMs = options.leaseDurationMs ?? 30_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 2_000;
    this.batchSize = options.batchSize ?? 10;
    this.workerId = options.workerId ?? `${hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`;
    this.backoffBaseMs = options.backoffBaseMs ?? 1_000;
    this.backoffMaxMs = options.backoffMaxMs ?? 30_000;
  }

  get isConfigured(): boolean {
    return this.vapid !== null && this.sender !== null;
  }

  get publicKey(): string | null {
    return this.vapid?.publicKey ?? null;
  }

  start(): void {
    if (this.timer || !this.sender) return;
    this.timer = setInterval(() => {
      void this.processPending();
    }, this.pollIntervalMs);
    this.timer.unref?.();
    void this.processPending();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  kick(): void {
    if (!this.sender) return;
    void this.processPending();
  }

  async getStatusForUser(userId: string): Promise<PushStatusResponse> {
    const subs = await this.repo.listByUser(userId);
    const active = subs.filter((s) => s.enabled);
    const matchIds = Array.from(
      new Set(active.map((s) => s.matchId).filter((id): id is string => Boolean(id))),
    );
    return {
      configured: this.isConfigured,
      publicKey: this.publicKey,
      subscribedCount: active.length,
      matchIds,
    };
  }

  async getStatusForGuest(guestTokenHash: string | null): Promise<PushStatusResponse> {
    if (!guestTokenHash) {
      return {
        configured: this.isConfigured,
        publicKey: this.publicKey,
        subscribedCount: 0,
        matchIds: [],
      };
    }
    const subs = await this.repo.listByGuest(guestTokenHash);
    const active = subs.filter((s) => s.enabled);
    const matchIds = Array.from(
      new Set(active.map((s) => s.matchId).filter((id): id is string => Boolean(id))),
    );
    return {
      configured: this.isConfigured,
      publicKey: this.publicKey,
      subscribedCount: active.length,
      matchIds,
    };
  }

  /**
   * Idempotently enqueues a durable wicket notification job in PostgreSQL.
   * Ignores non-wickets and non-dismissal `retired_hurt` events.
   */
  async enqueueWicketJob(
    ball: StoredBallRecord,
    matchSlug?: string | null,
  ): Promise<{ readonly created: boolean }> {
    if (!ball.isWicket || ball.wicketType === 'retired_hurt') {
      return { created: false };
    }

    const routeSlug = matchSlug ?? ball.matchId;
    const payload: WicketPushPayload = {
      title: 'Krikbuzz Live — WICKET!',
      body: `${ball.dismissedBatter ?? ball.batter} out (${(ball.wicketType ?? 'wicket').replace('_', ' ')}) — bowled by ${ball.bowler}.`,
      matchId: ball.matchId,
      url: `/match/${routeSlug}`,
      seq: ball.seq,
      timestamp: ball.createdAt.toISOString(),
    };

    return this.jobRepo.enqueueJob({
      matchId: ball.matchId,
      seq: ball.seq,
      notificationType: 'wicket',
      payload,
      maxAttempts: this.maxAttempts,
    });
  }

  /**
   * Atomically claims and processes pending or lease-expired push notification jobs.
   */
  async processPending(now = new Date()): Promise<ProcessPushResult> {
    if (!this.sender) {
      return { claimed: 0, sent: 0, removed: 0, retried: 0, failed: 0 };
    }
    if (this.processing) {
      this.needsRepass = true;
      return { claimed: 0, sent: 0, removed: 0, retried: 0, failed: 0 };
    }

    this.processing = true;
    let claimed = 0;
    let sent = 0;
    let removed = 0;
    let retried = 0;
    let failed = 0;

    try {
      do {
        this.needsRepass = false;
        const jobs = await this.jobRepo.claimNextJobs({
          workerId: this.workerId,
          limit: this.batchSize,
          leaseDurationMs: this.leaseDurationMs,
          now,
        });
        claimed += jobs.length;

        for (const job of jobs) {
          const payloadJson = JSON.stringify(job.payload);
          const alreadyDelivered = new Set(job.deliveredSubscriptionIds);
          const subs = await this.repo.listActiveForMatch(job.matchId);

          let hadTransientError = false;
          let lastError = 'Push provider delivery failed.';

          for (const sub of subs) {
            if (alreadyDelivered.has(sub.id)) {
              continue;
            }
            try {
              await this.sender.sendNotification(sub, payloadJson);
              await this.jobRepo.recordDeliveredSubscription(job.id, this.workerId, sub.id);
              alreadyDelivered.add(sub.id);
              sent += 1;
            } catch (error) {
              if (isExpiredSubscriptionError(error)) {
                await this.repo.deleteByEndpoint(sub.endpoint);
                removed += 1;
              } else {
                hadTransientError = true;
                lastError =
                  error instanceof Error ? error.message : 'Temporary push provider error';
              }
            }
          }

          if (!hadTransientError) {
            await this.jobRepo.markSent(job.id, this.workerId);
          } else if (job.attempts >= job.maxAttempts) {
            await this.jobRepo.markFailed(job.id, this.workerId, lastError);
            failed += 1;
          } else {
            const delayMs = calculateBackoffDelayMs(job.attempts, {
              baseMs: this.backoffBaseMs,
              maxMs: this.backoffMaxMs,
            });
            await this.jobRepo.scheduleRetry(
              job.id,
              this.workerId,
              new Date(now.getTime() + delayMs),
              lastError,
            );
            retried += 1;
          }
        }
      } while (this.needsRepass);
    } finally {
      this.processing = false;
    }

    return { claimed, sent, removed, retried, failed };
  }

  /**
   * Convenience method: durably enqueues the wicket job and triggers immediate processing.
   */
  async dispatchForDelivery(
    ball: StoredBallRecord,
    matchSlug?: string | null,
    now = new Date(),
  ): Promise<ProcessPushResult> {
    const enqueued = await this.enqueueWicketJob(ball, matchSlug);
    if (!enqueued.created) {
      return { claimed: 0, sent: 0, removed: 0, retried: 0, failed: 0 };
    }
    return this.processPending(now);
  }
}
