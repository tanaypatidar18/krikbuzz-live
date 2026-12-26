import type { Redis } from 'ioredis';

/**
 * Tracks active WebSocket viewers per match for viewer-aware AI commentary gating.
 *
 * - Single-instance dev/test: `InMemoryMatchViewerPresence`.
 * - Multi-instance production: `RedisMatchViewerPresence` using TTL-scored ZSETs
 *   so crashed API instances automatically expire stale viewer entries and never
 *   cause process-local viewer blindness across instances.
 */
export interface MatchViewerPresence {
  addViewer(matchId: string, viewerId: string): Promise<void>;
  refreshViewer?(matchId: string, viewerId: string): Promise<void>;
  removeViewer(matchId: string, viewerId: string): Promise<void>;
  getViewerCount(matchId: string): Promise<number>;
  getActiveMatchIds(): Promise<string[]>;
}

export class InMemoryMatchViewerPresence implements MatchViewerPresence {
  private readonly viewersByMatch = new Map<string, Map<string, number>>();

  constructor(
    private readonly ttlMs = 60_000,
    private readonly nowFn: () => number = () => Date.now(),
  ) {}

  private pruneMatch(matchId: string, now: number): Map<string, number> | undefined {
    const map = this.viewersByMatch.get(matchId);
    if (!map) return undefined;
    for (const [viewerId, expiresAt] of map.entries()) {
      if (expiresAt <= now) {
        map.delete(viewerId);
      }
    }
    if (map.size === 0) {
      this.viewersByMatch.delete(matchId);
      return undefined;
    }
    return map;
  }

  async addViewer(matchId: string, viewerId: string): Promise<void> {
    const now = this.nowFn();
    let map = this.viewersByMatch.get(matchId);
    if (!map) {
      map = new Map();
      this.viewersByMatch.set(matchId, map);
    }
    map.set(viewerId, now + this.ttlMs);
  }

  async refreshViewer(matchId: string, viewerId: string): Promise<void> {
    await this.addViewer(matchId, viewerId);
  }

  async removeViewer(matchId: string, viewerId: string): Promise<void> {
    const map = this.viewersByMatch.get(matchId);
    if (!map) return;
    map.delete(viewerId);
    if (map.size === 0) {
      this.viewersByMatch.delete(matchId);
    }
  }

  async getViewerCount(matchId: string): Promise<number> {
    const map = this.pruneMatch(matchId, this.nowFn());
    return map ? map.size : 0;
  }

  async getActiveMatchIds(): Promise<string[]> {
    const now = this.nowFn();
    const active: string[] = [];
    for (const matchId of [...this.viewersByMatch.keys()]) {
      const map = this.pruneMatch(matchId, now);
      if (map && map.size > 0) {
        active.push(matchId);
      }
    }
    return active;
  }
}

const ACTIVE_MATCHES_KEY = 'krikbuzz:viewers:matches';

function viewerKey(matchId: string): string {
  return `krikbuzz:viewers:match:${matchId}`;
}

export class RedisMatchViewerPresence implements MatchViewerPresence {
  private readonly fallback: InMemoryMatchViewerPresence;

  constructor(
    private readonly getRedis: () => Redis | null,
    private readonly instanceId: string,
    private readonly ttlMs = 60_000,
    private readonly nowFn: () => number = () => Date.now(),
  ) {
    this.fallback = new InMemoryMatchViewerPresence(ttlMs, nowFn);
  }

  private member(viewerId: string): string {
    return `${this.instanceId}:${viewerId}`;
  }

  async addViewer(matchId: string, viewerId: string): Promise<void> {
    await this.fallback.addViewer(matchId, viewerId);
    const redis = this.getRedis();
    if (!redis || redis.status !== 'ready') return;
    const expiresAt = this.nowFn() + this.ttlMs;
    const key = viewerKey(matchId);
    try {
      await redis
        .multi()
        .zadd(key, expiresAt, this.member(viewerId))
        .pexpire(key, this.ttlMs * 2)
        .sadd(ACTIVE_MATCHES_KEY, matchId)
        .exec();
    } catch {
      // Never block WebSocket connections or simulator execution on Redis presence hiccups.
    }
  }

  async refreshViewer(matchId: string, viewerId: string): Promise<void> {
    await this.addViewer(matchId, viewerId);
  }

  async removeViewer(matchId: string, viewerId: string): Promise<void> {
    await this.fallback.removeViewer(matchId, viewerId);
    const redis = this.getRedis();
    if (!redis || redis.status !== 'ready') return;
    const key = viewerKey(matchId);
    try {
      await redis.zrem(key, this.member(viewerId));
      const remaining = await redis.zcard(key);
      if (remaining === 0) {
        await redis.srem(ACTIVE_MATCHES_KEY, matchId);
      }
    } catch {
      // Safe best-effort removal; TTL handles automatic cleanup.
    }
  }

  async getViewerCount(matchId: string): Promise<number> {
    const redis = this.getRedis();
    if (!redis || redis.status !== 'ready') {
      return this.fallback.getViewerCount(matchId);
    }
    const key = viewerKey(matchId);
    const now = this.nowFn();
    try {
      await redis.zremrangebyscore(key, '-inf', now);
      const count = await redis.zcard(key);
      if (count === 0) {
        await redis.srem(ACTIVE_MATCHES_KEY, matchId);
      }
      return count;
    } catch {
      return this.fallback.getViewerCount(matchId);
    }
  }

  async getActiveMatchIds(): Promise<string[]> {
    const redis = this.getRedis();
    if (!redis || redis.status !== 'ready') {
      return this.fallback.getActiveMatchIds();
    }
    try {
      const matchIds = await redis.smembers(ACTIVE_MATCHES_KEY);
      if (matchIds.length === 0) {
        return [];
      }
      const active: string[] = [];
      for (const matchId of matchIds) {
        const count = await this.getViewerCount(matchId);
        if (count > 0) {
          active.push(matchId);
        }
      }
      return active;
    } catch {
      return this.fallback.getActiveMatchIds();
    }
  }
}
