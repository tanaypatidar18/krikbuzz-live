'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { BallBroadcastEvent } from '@krikbuzz/shared';
import type { StreamConnectionState } from '@/data/mock/types';
import { loadScorecardSnapshot, saveScorecardSnapshot } from '@/lib/offline/scorecard-cache';
import {
  ballRecordFromBroadcast,
  calculateReconnectDelayMs,
  fetchBallsSince,
  fetchMatchScoreboard,
  formatOversFromLegalBalls,
  getWebSocketBaseUrl,
  parseBallBroadcastEvent,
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
  const [retryNonce, setRetryNonce] = useState(0);

  const lastSeqRef = useRef(0);
  const scoreboardRef = useRef<ApiMatchScoreboard | null>(null);
  const reconnectAttemptRef = useRef(0);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isRecoveringRef = useRef(false);

  const applyFreshScoreboard = useCallback(
    (fresh: ApiMatchScoreboard) => {
      scoreboardRef.current = fresh;
      setScoreboard(fresh);
      setLiveBalls([...fresh.recentDeliveries]);
      setIsOfflineCached(false);
      const savedOk = saveScorecardSnapshot(matchId, fresh);
      setLastSyncedAt(savedOk ? new Date().toISOString() : new Date().toISOString());
      if (fresh.lastSeq > lastSeqRef.current) {
        lastSeqRef.current = fresh.lastSeq;
        setLastSeq(fresh.lastSeq);
      }
    },
    [matchId],
  );

  const retry = useCallback(() => {
    reconnectAttemptRef.current = 0;
    setError(null);
    setConnectionState('connecting');
    setRetryNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    const abortController = new AbortController();

    const scheduleScoreboardRefresh = () => {
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
      }
      refreshTimerRef.current = setTimeout(() => {
        if (disposed) return;
        void fetchMatchScoreboard(matchId, abortController.signal)
          .then((fresh) => {
            if (disposed) return;
            applyFreshScoreboard(fresh);
          })
          .catch(() => {
            // Keep existing authoritative state on transient refresh failure.
          });
      }, 250);
    };

    const reconcileViaHttp = async (sinceSeq: number) => {
      if (isRecoveringRef.current || disposed) return;
      isRecoveringRef.current = true;
      setConnectionState('recovering');

      try {
        const missed = await fetchBallsSince(matchId, sinceSeq, abortController.signal);
        if (disposed) return;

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
          if (!disposed) {
            applyFreshScoreboard(fresh);
          }
        }
      } catch {
        if (!disposed) {
          setError('Sequence gap detected; unable to complete HTTP reconciliation yet.');
        }
      } finally {
        isRecoveringRef.current = false;
        if (!disposed && socket && socket.readyState === WebSocket.OPEN) {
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
      if (disposed) return;

      const wsUrl = `${getWebSocketBaseUrl()}?matchId=${encodeURIComponent(matchId)}&since=${lastSeqRef.current}`;
      try {
        socket = new WebSocket(wsUrl);
      } catch {
        setConnectionState('disconnected');
        setError('Unable to initialize WebSocket connection.');
        return;
      }

      socket.onopen = () => {
        if (disposed) return;
        reconnectAttemptRef.current = 0;
        setError(null);
        setConnectionState('connected');
      };

      socket.onmessage = (messageEvent) => {
        if (disposed || typeof messageEvent.data !== 'string') return;
        const parsed = parseBallBroadcastEvent(messageEvent.data);
        if (parsed) {
          handleBallEvent(parsed);
        }
      };

      socket.onerror = () => {
        // `onclose` handles reconnect scheduling cleanly.
      };

      socket.onclose = () => {
        if (disposed) return;
        const attempt = reconnectAttemptRef.current;
        if (attempt >= 6) {
          setConnectionState('disconnected');
          setError('Live WebSocket stream disconnected. Retry when the API server is running.');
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
      setConnectionState('connecting');
      setError(null);
      try {
        const initial = await fetchMatchScoreboard(matchId, abortController.signal);
        if (disposed) return;
        applyFreshScoreboard(initial);
        connectSocket();
      } catch (err) {
        if (disposed) return;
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
          return;
        }
        setIsOfflineCached(false);
        setLastSyncedAt(null);
        setConnectionState('disconnected');
        setError(
          err instanceof Error
            ? `Live API unavailable (${err.message}). Retry once the backend is running.`
            : 'Live API unavailable. Retry once the backend is running.',
        );
      }
    };

    const handleOffline = () => {
      if (disposed) return;
      if (scoreboardRef.current) {
        setIsOfflineCached(true);
        setError('You are offline. Showing last synced scorecard snapshot.');
      }
      setConnectionState('disconnected');
    };

    const handleOnline = () => {
      if (disposed) return;
      reconnectAttemptRef.current = 0;
      setRetryNonce((n) => n + 1);
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    void bootstrap();

    return () => {
      disposed = true;
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      abortController.abort();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      if (socket) {
        socket.onclose = null;
        socket.close();
      }
    };
  }, [matchId, retryNonce, applyFreshScoreboard]);

  return {
    connectionState,
    scoreboard,
    liveBalls,
    lastSeq,
    error,
    hasLiveData: scoreboard !== null && !isOfflineCached,
    isOfflineCached,
    lastSyncedAt,
    retry,
  };
}
