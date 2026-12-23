import webpush from 'web-push';
import type { PushStatusResponse } from '@krikbuzz/shared';
import type { StoredBallRecord } from '../simulator/simulator.types.js';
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
    webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  }

  async sendNotification(sub: StoredPushSubscription, payloadJson: string): Promise<void> {
    await webpush.sendNotification(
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

/**
 * Asynchronous wicket push notification coordinator.
 * - Never blocks simulator scoring or WebSocket broadcasting.
 * - Ignores non-dismissal `retired_hurt` events.
 * - Deduplicates notifications per `(matchId, seq)` to prevent double sends.
 * - Retries transient provider errors up to `maxAttempts` and removes expired (404/410) devices.
 */
export class PushNotificationService {
  private readonly sentKeys = new Set<string>();
  private readonly maxAttempts: number;

  constructor(
    private readonly repo: PushSubscriptionRepository,
    private readonly vapid: VapidConfig | null,
    private readonly sender: PushSender | null,
    options: { readonly maxAttempts?: number } = {},
  ) {
    this.maxAttempts = options.maxAttempts ?? 2;
  }

  get isConfigured(): boolean {
    return this.vapid !== null && this.sender !== null;
  }

  get publicKey(): string | null {
    return this.vapid?.publicKey ?? null;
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

  async dispatchForDelivery(
    ball: StoredBallRecord,
    matchSlug?: string | null,
  ): Promise<{ readonly sent: number; readonly removed: number; readonly failed: number }> {
    // Only send for true wicket dismissals (never `retired_hurt`).
    if (!ball.isWicket || ball.wicketType === 'retired_hurt') {
      return { sent: 0, removed: 0, failed: 0 };
    }
    if (!this.sender) {
      return { sent: 0, removed: 0, failed: 0 };
    }

    const dedupeKey = `${ball.matchId}:${ball.seq}`;
    if (this.sentKeys.has(dedupeKey)) {
      return { sent: 0, removed: 0, failed: 0 };
    }
    this.sentKeys.add(dedupeKey);
    if (this.sentKeys.size > 1000) {
      const oldest = this.sentKeys.values().next().value;
      if (oldest !== undefined) this.sentKeys.delete(oldest);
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
    const payloadJson = JSON.stringify(payload);

    const subs = await this.repo.listActiveForMatch(ball.matchId);
    let sent = 0;
    let removed = 0;
    let failed = 0;

    for (const sub of subs) {
      let delivered = false;
      for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
        try {
          await this.sender.sendNotification(sub, payloadJson);
          sent += 1;
          delivered = true;
          break;
        } catch (error) {
          if (isExpiredSubscriptionError(error)) {
            await this.repo.deleteByEndpoint(sub.endpoint);
            removed += 1;
            delivered = true;
            break;
          }
          if (attempt >= this.maxAttempts) {
            break;
          }
        }
      }
      if (!delivered) {
        failed += 1;
      }
    }

    return { sent, removed, failed };
  }
}
