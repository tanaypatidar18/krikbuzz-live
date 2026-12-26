'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { BallBroadcastEvent } from '@krikbuzz/shared';
import type { StreamConnectionState } from '@/data/mock/types';
import { loadScorecardSnapshot, saveScorecardSnapshot } from '@/lib/offline/scorecard-cache';
import {
  ballRecordFromBroadcast,
  calculateReconnectDelayMs,
  checkApiHealth,
  fetchBallsSince,
  fetchMatchScoreboard,
  formatOversFromLegalBalls,
  getWebSocketBaseUrl,
  parseBallBroadcastEvent,
  resolveNextSequenceFromScoreboard,
  type ApiBallRecord,
  type ApiMatchScoreboard,
} from '@/lib/api/matches';

export interface UseMatchStreamResult {
  readonly connectionState: StreamConnectionState;
  readonly scoreboard: ApiMatchScoreboard | null;
  readonly liveBalls: readonly ApiBallRecord[];
  readonly lastSeq: number;
  readonly error: string | null;
  readonly hasLiveData: boolean;
  readonly isOfflineCached: boolean;
  readonly lastSyncedAt: string | null;
  readonly connectedCount: number;
  readonly retry: () => void;
}

function applyBallToScoreboard(
  current: ApiMatchScoreboard,
  ball: ApiBallRecord,
  inningsNumber: number,
): ApiMatchScoreboard {
  if (ball.seq <= current.lastSeq) {
    return current;
  }

  const inningsList = current.innings.map((inn) => {
    if (inn.inningsNumber !== inningsNumber) {
      return inn;
    }
    const nextLegal = inn.legalBalls + (ball.isLegal ? 1 : 0);
    const nextRuns = inn.runs + ball.totalRuns;
    const nextWickets = inn.wickets + (ball.isWicket && ball.wicketType !== 'retired_hurt' ? 1 : 0);
    const nextRunRate = nextLegal > 0 ? Math.round((nextRuns / (nextLegal / 6)) * 100) / 100 : 0;

    return {
      ...inn,
      runs: nextRuns,
      wickets: nextWickets,
      legalBalls: nextLegal,
      overs: formatOversFromLegalBalls(nextLegal),
      extras: inn.extras + ball.extras,
      runRate: nextRunRate,
      status: 'in_progress' as const,
    };
  });

  const active = inningsList.find((i) => i.inningsNumber === inningsNumber) ?? null;
  const requiredRuns =
    current.targetRuns !== null && active ? Math.max(0, current.targetRuns - active.runs) : null;
  const ballsRemaining =
    current.targetRuns !== null && active
      ? Math.max(0, current.oversPerInnings * 6 - active.legalBalls)
      : null;
  const requiredRunRate =
    requiredRuns !== null && ballsRemaining !== null && ballsRemaining > 0
      ? Math.round((requiredRuns / (ballsRemaining / 6)) * 100) / 100
      : null;

  return {
    ...current,
    status: current.status === 'scheduled' ? 'live' : current.status,
    currentInnings: inningsNumber,
    lastSeq: ball.seq,
    requiredRuns,
    ballsRemaining,
    requiredRunRate,
    innings: inningsList,
    currentScore: active
      ? {
          battingTeam: active.battingTeam,
          runs: active.runs,
          wickets: active.wickets,
          legalBalls: active.legalBalls,
          overs: active.overs,
          runRate: active.runRate,
          currentBatters: active.batters.filter((b) => b.status === 'batting'),
          currentBowler: active.bowlers.find((b) => b.isCurrent) ?? null,
        }
      : current.currentScore,
    recentDeliveries: [...current.recentDeliveries, ball].slice(-24),
  };
}

/**
 * Connects to the real backend `/ws?matchId=<id>&since=<seq>` stream with:
 * - Exponential backoff + jitter auto-reconnect
 * - Strict sequence deduplication
 * - Gap detection triggering HTTP `GET /api/matches/:id/balls?since=<seq>` reconciliation
 * - Authoritative scoreboard refreshes from PostgreSQL
 */
export function useMatchStream(matchId: string): UseMatchStreamResult {
  const [connectionState, setConnectionState] = useState<StreamConnectionState>('connecting');
  const [scoreboard, setScoreboard] = useState<ApiMatchScoreboard | null>(null);
  const [liveBalls, setLiveBalls] = useState<ApiBallRecord[]>([]);
  const [lastSeq, setLastSeq] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [isOfflineCached, setIsOfflineCached] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [connectedCount, setConnectedCount] = useState(0);
  const [retryNonce, setRetryNonce] = useState(0);

  const lastSeqRef = useRef(0);
  const scoreboardRef = useRef<ApiMatchScoreboard | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const reconnectAttemptRef = useRef(0);
  const bootstrapAttemptRef = useRef(0);
  const recoveryAttemptRef = useRef(0);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isRecoveringRef = useRef(false);

  const applyFreshScoreboard = useCallback(
    (fresh: ApiMatchScoreboard) => {
      scoreboardRef.current = fresh;
      setScoreboard(fresh);
      setLiveBalls([...fresh.recentDeliveries]);
      setIsOfflineCached(false);
      saveScorecardSnapshot(matchId, fresh);
      setLastSyncedAt(new Date().toISOString());
      const { nextSeq } = resolveNextSequenceFromScoreboard(lastSeqRef.current, fresh.lastSeq);
      if (nextSeq !== lastSeqRef.current) {
        lastSeqRef.current = nextSeq;
        setLastSeq(nextSeq);
      }
    },
    [matchId],
  );

  const closeActiveSocket = useCallback(() => {
    const existing = socketRef.current;
    socketRef.current = null;
    if (existing) {
      existing.onopen = null;
      existing.onmessage = null;
      existing.onerror = null;
      existing.onclose = null;
      try {
        if (
          existing.readyState === WebSocket.OPEN ||
          existing.readyState === WebSocket.CONNECTING
        ) {
          existing.close();
        }
      } catch {
        // Ignore teardown race.
      }
    }
  }, []);

  const retry = useCallback(() => {
    closeActiveSocket();
    reconnectAttemptRef.current = 0;
    bootstrapAttemptRef.current = 0;
    recoveryAttemptRef.current = 0;
    isRecoveringRef.current = false;
    setError(null);
    setConnectionState('connecting');
    setRetryNonce((n) => n + 1);
  }, [closeActiveSocket]);

  useEffect(() => {
    let isActive = true;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let bootstrapTimer: ReturnType<typeof setTimeout> | null = null;
    let recoveryProbeTimer: ReturnType<typeof setTimeout> | null = null;
    let needsRecoveryProbe = false;
    const abortController = new AbortController();

    const clearTimers = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (bootstrapTimer) {
        clearTimeout(bootstrapTimer);
        bootstrapTimer = null;
      }
      if (recoveryProbeTimer) {
        clearTimeout(recoveryProbeTimer);
        recoveryProbeTimer = null;
      }
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };

    const scheduleRecoveryProbe = () => {
      if (!isActive || recoveryProbeTimer) return;
      needsRecoveryProbe = true;
      const attempt = recoveryAttemptRef.current;
      recoveryAttemptRef.current = attempt + 1;
      // Bounded backoff (1s -> 2s -> 4s -> 8s -> max 10s) so slow Wi-Fi / API warm-up
      // always recovers automatically without manual page refresh.
      const delayMs = calculateReconnectDelayMs(attempt);
      recoveryProbeTimer = setTimeout(() => {
        recoveryProbeTimer = null;
        if (!isActive) return;
        const browserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        if (browserOffline) {
          scheduleRecoveryProbe();
          return;
        }
        void checkApiHealth(abortController.signal).then((healthy) => {
          if (!isActive || abortController.signal.aborted) return;
          if (healthy) {
            needsRecoveryProbe = false;
            recoveryAttemptRef.current = 0;
            reconnectAttemptRef.current = 0;
            bootstrapAttemptRef.current = 0;
            setError(null);
            setConnectionState('connecting');
            void bootstrap();
          } else {
            scheduleRecoveryProbe();
          }
        });
      }, delayMs);
    };

    const showOfflineCachedIfUnreachable = async (fallbackMessage: string) => {
      const browserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      const healthOk = browserOffline ? false : await checkApiHealth(abortController.signal);
      if (!isActive || abortController.signal.aborted) return;

      if (!browserOffline && healthOk) {
        // Backend API is reachable — keep live data (do NOT lock into OFFLINE CACHED mode)
        // and continue probing WS reconnection.
        setIsOfflineCached(false);
        setConnectionState('disconnected');
        setError('Live WebSocket stream disconnected. API is reachable — reconnecting...');
        scheduleRecoveryProbe();
        return;
      }

      const cached = loadScorecardSnapshot(matchId);
      if (cached) {
        scoreboardRef.current = cached.scoreboard;
        setScoreboard(cached.scoreboard);
        setLiveBalls([...cached.scoreboard.recentDeliveries]);
        lastSeqRef.current = cached.scoreboard.lastSeq;
        setLastSeq(cached.scoreboard.lastSeq);
        setIsOfflineCached(true);
        setLastSyncedAt(cached.syncedAt);
        setConnectionState('disconnected');
        setError('Showing last synced scorecard snapshot while offline.');
        scheduleRecoveryProbe();
        return;
      }

      setIsOfflineCached(false);
      setLastSyncedAt(null);
      setConnectionState('disconnected');
      setError(fallbackMessage);
      scheduleRecoveryProbe();
    };

    const scheduleScoreboardRefresh = () => {
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
      }
      refreshTimerRef.current = setTimeout(() => {
        if (!isActive) return;
        void fetchMatchScoreboard(matchId, abortController.signal)
          .then((fresh) => {
            if (!isActive) return;
            applyFreshScoreboard(fresh);
          })
          .catch(() => {
            // Keep existing authoritative state on transient refresh failure.
          });
      }, 250);
    };

    const reconcileViaHttp = async (sinceSeq: number) => {
      if (isRecoveringRef.current || !isActive) return;
      isRecoveringRef.current = true;
      setConnectionState('recovering');

      try {
        const missed = await fetchBallsSince(matchId, sinceSeq, abortController.signal);
        if (!isActive) return;

        if (missed.length > 0) {
          const ordered = [...missed].sort((a, b) => a.seq - b.seq);
          const highest = ordered[ordered.length - 1]?.seq ?? sinceSeq;
          if (highest > lastSeqRef.current) {
            lastSeqRef.current = highest;
            setLastSeq(highest);
          }
          setLiveBalls((prev) => {
            const seen = new Set(prev.map((b) => b.seq));
            const merged = [...prev];
            for (const b of ordered) {
              if (!seen.has(b.seq)) {
                seen.add(b.seq);
                merged.push(b);
              }
            }
            return merged.sort((a, b) => a.seq - b.seq).slice(-48);
          });
          // Re-fetch full authoritative batter/bowler/run-rate snapshot.
          const fresh = await fetchMatchScoreboard(matchId, abortController.signal);
          if (isActive) {
            applyFreshScoreboard(fresh);
          }
        }
      } catch {
        if (isActive && !abortController.signal.aborted) {
          setError('Sequence gap detected; unable to complete HTTP reconciliation yet.');
        }
      } finally {
        isRecoveringRef.current = false;
        if (isActive && socketRef.current && socketRef.current.readyState === WebSocket.OPEN) {
          setConnectionState('connected');
        }
      }
    };

    const handleBallEvent = (event: BallBroadcastEvent) => {
      // Strictly deduplicate already-processed sequence numbers.
      if (event.seq <= lastSeqRef.current) {
        return;
      }

      // Detect sequence gaps immediately and reconcile from PostgreSQL via HTTP.
      if (lastSeqRef.current > 0 && event.seq > lastSeqRef.current + 1) {
        void reconcileViaHttp(lastSeqRef.current);
        return;
      }

      const record = ballRecordFromBroadcast(event);
      lastSeqRef.current = event.seq;
      setLastSeq(event.seq);
      setLiveBalls((prev) => {
        if (prev.some((b) => b.seq === record.seq)) return prev;
        return [...prev, record].slice(-48);
      });
      setScoreboard((prev) => {
        if (!prev) return prev;
        const next = applyBallToScoreboard(prev, record, event.innings);
        scoreboardRef.current = next;
        saveScorecardSnapshot(matchId, next);
        setLastSyncedAt(new Date().toISOString());
        return next;
      });
      scheduleScoreboardRefresh();
    };

    const connectSocket = () => {
      if (!isActive) return;

      closeActiveSocket();

      const wsUrl = `${getWebSocketBaseUrl()}?matchId=${encodeURIComponent(matchId)}&since=${lastSeqRef.current}`;
      let thisSocket: WebSocket;
      try {
        thisSocket = new WebSocket(wsUrl);
      } catch {
        void showOfflineCachedIfUnreachable('Unable to initialize WebSocket connection.');
        return;
      }
      socketRef.current = thisSocket;

      thisSocket.onopen = () => {
        // Guard against stale sockets closing/opening during StrictMode remount or retry().
        if (!isActive || socketRef.current !== thisSocket) return;
        if (recoveryProbeTimer) {
          clearTimeout(recoveryProbeTimer);
          recoveryProbeTimer = null;
        }
        needsRecoveryProbe = false;
        recoveryAttemptRef.current = 0;
        const wasReconnecting = reconnectAttemptRef.current > 0;
        reconnectAttemptRef.current = 0;
        setError(null);
        setIsOfflineCached(false);
        setConnectionState('connected');
        setConnectedCount((c) => c + 1);
        if (wasReconnecting || lastSeqRef.current > 0) {
          void reconcileViaHttp(lastSeqRef.current);
        }
      };

      thisSocket.onmessage = (messageEvent) => {
        if (!isActive || socketRef.current !== thisSocket) return;
        if (typeof messageEvent.data !== 'string') return;
        if (messageEvent.data === 'ping') {
          if (thisSocket.readyState === WebSocket.OPEN) {
            try {
              thisSocket.send('pong');
            } catch {
              // Ignore close race.
            }
          }
          return;
        }
        try {
          const raw = JSON.parse(messageEvent.data) as { type?: unknown };
          if (raw && typeof raw === 'object' && (raw.type === 'heartbeat' || raw.type === 'ping')) {
            if (thisSocket.readyState === WebSocket.OPEN) {
              try {
                thisSocket.send(
                  JSON.stringify({ type: 'pong', timestamp: new Date().toISOString() }),
                );
              } catch {
                // Ignore close race.
              }
            }
            return;
          }
        } catch {
          // Non-JSON message; ignore safely.
          return;
        }
        const parsed = parseBallBroadcastEvent(messageEvent.data);
        if (parsed) {
          handleBallEvent(parsed);
        }
      };

      thisSocket.onerror = () => {
        // Ignore stale sockets; `onclose` owns reconnect scheduling.
      };

      thisSocket.onclose = () => {
        if (!isActive || socketRef.current !== thisSocket) return;
        socketRef.current = null;
        const attempt = reconnectAttemptRef.current;
        if (attempt >= 5) {
          void showOfflineCachedIfUnreachable(
            'Live WebSocket stream disconnected. Retry when the API server is running.',
          );
          return;
        }
        reconnectAttemptRef.current = attempt + 1;
        setConnectionState('reconnecting');
        const delayMs = calculateReconnectDelayMs(attempt);
        reconnectTimer = setTimeout(() => {
          connectSocket();
        }, delayMs);
      };
    };

    const bootstrap = async () => {
      if (!isActive) return;
      if (bootstrapAttemptRef.current === 0) {
        setConnectionState('connecting');
      }
      setError(null);
      try {
        const initial = await fetchMatchScoreboard(matchId, abortController.signal);
        if (!isActive) return;
        bootstrapAttemptRef.current = 0;
        applyFreshScoreboard(initial);
        connectSocket();
      } catch (err) {
        // React StrictMode cleanup aborts the first mount's fetch — never flip to offline.
        if (!isActive || abortController.signal.aborted) return;

        const browserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        const attempt = bootstrapAttemptRef.current;
        if (!browserOffline && attempt < 2) {
          bootstrapAttemptRef.current = attempt + 1;
          setConnectionState('connecting');
          const delayMs = calculateReconnectDelayMs(attempt);
          bootstrapTimer = setTimeout(() => {
            void bootstrap();
          }, delayMs);
          return;
        }

        const msg =
          err instanceof Error
            ? `Live API unavailable (${err.message}). Retry once the backend is running.`
            : 'Live API unavailable. Retry once the backend is running.';
        await showOfflineCachedIfUnreachable(msg);
      }
    };

    const handleOffline = () => {
      if (!isActive) return;
      closeActiveSocket();
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (bootstrapTimer) {
        clearTimeout(bootstrapTimer);
        bootstrapTimer = null;
      }
      if (scoreboardRef.current) {
        setIsOfflineCached(true);
        setError('You are offline. Showing last synced scorecard snapshot.');
      }
      setConnectionState('disconnected');
      needsRecoveryProbe = true;
    };

    const triggerImmediateRecovery = () => {
      if (!isActive) return;
      const browserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (browserOffline) return;
      if (recoveryProbeTimer) {
        clearTimeout(recoveryProbeTimer);
        recoveryProbeTimer = null;
      }
      reconnectAttemptRef.current = 0;
      bootstrapAttemptRef.current = 0;
      recoveryAttemptRef.current = 0;
      needsRecoveryProbe = false;
      setConnectionState('connecting');
      setRetryNonce((n) => n + 1);
    };

    const handleOnline = () => {
      triggerImmediateRecovery();
    };

    const handleVisibilityChange = () => {
      if (!isActive || document.visibilityState !== 'visible') return;
      const socketOpen = socketRef.current?.readyState === WebSocket.OPEN;
      if (needsRecoveryProbe || !socketOpen) {
        triggerImmediateRecovery();
      }
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    void bootstrap();

    return () => {
      isActive = false;
      isRecoveringRef.current = false;
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      abortController.abort();
      clearTimers();
      closeActiveSocket();
    };
  }, [matchId, retryNonce, applyFreshScoreboard, closeActiveSocket]);

  return {
    connectionState,
    scoreboard,
    liveBalls,
    lastSeq,
    error,
    hasLiveData: scoreboard !== null && !isOfflineCached,
    isOfflineCached,
    lastSyncedAt,
    connectedCount,
    retry,
  };
}
