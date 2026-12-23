import type { PrismaClient } from '@prisma/client';

export interface StoredPushSubscription {
  readonly id: string;
  readonly userId: string;
  readonly matchId: string | null;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly enabled: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface UpsertPushSubscriptionInput {
  readonly userId: string;
  readonly matchId: string | null;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly enabled: boolean;
}

export interface PushSubscriptionRepository {
  upsertForUser(input: UpsertPushSubscriptionInput): Promise<StoredPushSubscription>;
  deleteOwnedByUser(
    userId: string,
    endpoint: string,
  ): Promise<'deleted' | 'forbidden' | 'not_found'>;
  deleteByEndpoint(endpoint: string): Promise<void>;
  listByUser(userId: string): Promise<StoredPushSubscription[]>;
  listActiveForMatch(matchId: string): Promise<StoredPushSubscription[]>;
}

export class PrismaPushSubscriptionRepository implements PushSubscriptionRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async upsertForUser(input: UpsertPushSubscriptionInput): Promise<StoredPushSubscription> {
    const existing = await this.prisma.pushSubscription.findUnique({
      where: { endpoint: input.endpoint },
    });

    // Prevent one authenticated user from hijacking another user's device endpoint.
    if (existing && existing.userId !== input.userId) {
      throw new Error('SUBSCRIPTION_OWNERSHIP_CONFLICT');
    }

    if (existing) {
      return this.prisma.pushSubscription.update({
        where: { endpoint: input.endpoint },
        data: {
          matchId: input.matchId,
          p256dh: input.p256dh,
          auth: input.auth,
          enabled: input.enabled,
        },
      });
    }

    return this.prisma.pushSubscription.create({
      data: {
        userId: input.userId,
        matchId: input.matchId,
        endpoint: input.endpoint,
        p256dh: input.p256dh,
        auth: input.auth,
        enabled: input.enabled,
      },
    });
  }

  async deleteOwnedByUser(
    userId: string,
    endpoint: string,
  ): Promise<'deleted' | 'forbidden' | 'not_found'> {
    const existing = await this.prisma.pushSubscription.findUnique({
      where: { endpoint },
      select: { id: true, userId: true },
    });
    if (!existing) return 'not_found';
    if (existing.userId !== userId) return 'forbidden';
    await this.prisma.pushSubscription.delete({ where: { id: existing.id } });
    return 'deleted';
  }

  async deleteByEndpoint(endpoint: string): Promise<void> {
    await this.prisma.pushSubscription.deleteMany({ where: { endpoint } });
  }

  async listByUser(userId: string): Promise<StoredPushSubscription[]> {
    return this.prisma.pushSubscription.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async listActiveForMatch(matchId: string): Promise<StoredPushSubscription[]> {
    return this.prisma.pushSubscription.findMany({
      where: {
        enabled: true,
        OR: [{ matchId }, { matchId: null }],
      },
    });
  }
}
