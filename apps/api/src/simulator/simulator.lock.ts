import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { DEFAULT_LOCK_TTL_MS } from './simulator.config.js';

export interface SimulatorLock {
  acquire(matchId: string, ownerId: string, ttlMs?: number): Promise<boolean>;
  release(matchId: string, ownerId: string): Promise<void>;
}

export function createLockOwnerId(prefix = 'api'): string {
  return `${prefix}-${process.pid}-${randomUUID().slice(0, 8)}`;
}

/**
 * Database-backed lease lock compatible with Supavisor transaction pooling (`:6543`).
 * Prevents two API replicas or overlapping scheduler ticks from simulating the same
 * match concurrently. Automatically expires after `ttlMs` so crashed workers recover.
 */
export class PrismaSimulatorLock implements SimulatorLock {
  constructor(private readonly prisma: PrismaClient) {}

  async acquire(
    matchId: string,
    ownerId: string,
    ttlMs: number = DEFAULT_LOCK_TTL_MS,
  ): Promise<boolean> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMs);

    const rows = await this.prisma.$queryRaw<{ owner_id: string }[]>`
      INSERT INTO "public"."simulator_locks" ("match_id", "owner_id", "expires_at", "acquired_at", "updated_at")
      VALUES (${matchId}::uuid, ${ownerId}, ${expiresAt}, ${now}, ${now})
      ON CONFLICT ("match_id") DO UPDATE
        SET "owner_id" = EXCLUDED."owner_id",
            "expires_at" = EXCLUDED."expires_at",
            "updated_at" = EXCLUDED."updated_at"
        WHERE "public"."simulator_locks"."expires_at" <= ${now}
           OR "public"."simulator_locks"."owner_id" = EXCLUDED."owner_id"
      RETURNING "owner_id";
    `;

    return rows.length > 0 && rows[0]?.owner_id === ownerId;
  }

  async release(matchId: string, ownerId: string): Promise<void> {
    await this.prisma.simulatorLock.deleteMany({
      where: { matchId, ownerId },
    });
  }
}
