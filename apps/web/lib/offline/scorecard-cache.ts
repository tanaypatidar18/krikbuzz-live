import type { ApiMatchScoreboard } from '@/lib/api/matches';

const CACHE_KEY_PREFIX = 'krikbuzz:scorecard:v1:';
const CACHE_VERSION = 1;

export interface CachedScorecardSnapshot {
  readonly version: number;
  readonly matchId: string;
  readonly syncedAt: string;
  readonly scoreboard: ApiMatchScoreboard;
}

/**
 * Stores ONLY safe, public match scorecard snapshots for offline viewing.
 * Never stores tokens, emails, user profiles, chat messages, or authenticated responses.
 */
export function saveScorecardSnapshot(
  matchId: string,
  scoreboard: ApiMatchScoreboard,
  storage?: Storage,
): boolean {
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  if (!store) return false;
  try {
    const snapshot: CachedScorecardSnapshot = {
      version: CACHE_VERSION,
      matchId,
      syncedAt: new Date().toISOString(),
      scoreboard,
    };
    store.setItem(`${CACHE_KEY_PREFIX}${matchId}`, JSON.stringify(snapshot));
    return true;
  } catch {
    return false;
  }
}

export function loadScorecardSnapshot(
  matchId: string,
  storage?: Storage,
): CachedScorecardSnapshot | null {
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  if (!store) return null;
  try {
    const raw = store.getItem(`${CACHE_KEY_PREFIX}${matchId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedScorecardSnapshot>;
    if (
      parsed.version !== CACHE_VERSION ||
      parsed.matchId !== matchId ||
      typeof parsed.syncedAt !== 'string' ||
      !parsed.scoreboard ||
      typeof parsed.scoreboard !== 'object'
    ) {
      return null;
    }
    return parsed as CachedScorecardSnapshot;
  } catch {
    return null;
  }
}

export function clearScorecardSnapshot(matchId: string, storage?: Storage): void {
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  if (!store) return;
  try {
    store.removeItem(`${CACHE_KEY_PREFIX}${matchId}`);
  } catch {
    // Ignore storage errors
  }
}
