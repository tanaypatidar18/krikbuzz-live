import type { PrismaClient } from '@prisma/client';

export interface StoredPushSubscription {
  readonly id: string;
  readonly userId: string | null;
  readonly guestTokenHash?: string | null | undefined;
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
  readonly guestTokenHash?: string | null | undefined;
  readonly matchId: string | null;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly enabled: boolean;
}

export interface UpsertGuestPushSubscriptionInput {
  readonly guestTokenHash: string;
  readonly matchId: string | null;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly enabled: boolean;
}

export interface PushSubscriptionRepository {
  upsertForUser(input: UpsertPushSubscriptionInput): Promise<StoredPushSubscription>;
  upsertForGuest(input: UpsertGuestPushSubscriptionInput): Promise<StoredPushSubscription>;
  deleteOwnedByUser(
    userId: string,
    endpoint: string,
  ): Promise<'deleted' | 'forbidden' | 'not_found'>;
  deleteOwnedByGuest(
    guestTokenHash: string,
    endpoint: string,
  ): Promise<'deleted' | 'forbidden' | 'not_found'>;
  deleteByEndpoint(endpoint: string): Promise<void>;
  listByUser(userId: string): Promise<StoredPushSubscription[]>;
  listByGuest(guestTokenHash: string): Promise<StoredPushSubscription[]>;
  listActiveForMatch(matchId: string): Promise<StoredPushSubscription[]>;
}

export class PrismaPushSubscriptionRepository implements PushSubscriptionRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async upsertForUser(input: UpsertPushSubscriptionInput): Promise<StoredPushSubscription> {
    const existing = await this.prisma.pushSubscription.findUnique({
      where: { endpoint: input.endpoint },
    });

    if (existing) {
      // Allow atomic guest -> authenticated user claim ONLY when caller presents matching guest cookie hash.
      const isMatchingGuestClaim =
        existing.userId === null &&
        Boolean(input.guestTokenHash) &&
        existing.guestTokenHash === input.guestTokenHash;

      if (existing.userId !== input.userId && !isMatchingGuestClaim) {
        throw new Error('SUBSCRIPTION_OWNERSHIP_CONFLICT');
      }

      return this.prisma.pushSubscription.update({
        where: { endpoint: input.endpoint },
        data: {
          userId: input.userId,
          guestTokenHash: null,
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
        guestTokenHash: null,
        matchId: input.matchId,
        endpoint: input.endpoint,
        p256dh: input.p256dh,
        auth: input.auth,
        enabled: input.enabled,
      },
    });
  }

  async upsertForGuest(input: UpsertGuestPushSubscriptionInput): Promise<StoredPushSubscription> {
    const existing = await this.prisma.pushSubscription.findUnique({
      where: { endpoint: input.endpoint },
    });

    if (
      existing &&
      (existing.userId !== null || existing.guestTokenHash !== input.guestTokenHash)
    ) {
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
        userId: null,
        guestTokenHash: input.guestTokenHash,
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

  async deleteOwnedByGuest(
    guestTokenHash: string,
    endpoint: string,
  ): Promise<'deleted' | 'forbidden' | 'not_found'> {
    const existing = await this.prisma.pushSubscription.findUnique({
      where: { endpoint },
      select: { id: true, userId: true, guestTokenHash: true },
    });
    if (!existing) return 'not_found';
    if (existing.userId !== null || existing.guestTokenHash !== guestTokenHash) return 'forbidden';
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

  async listByGuest(guestTokenHash: string): Promise<StoredPushSubscription[]> {
    return this.prisma.pushSubscription.findMany({
      where: { guestTokenHash },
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
