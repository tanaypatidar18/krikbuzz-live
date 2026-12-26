'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  chatMessageEventSchema,
  commentaryEventSchema,
  commentaryStatusEventSchema,
  leaderboardUpdateEventSchema,
  predictionResultEventSchema,
  predictionUpdateEventSchema,
  type ChatMessageEvent,
  type CommentaryEvent,
  type CommentaryStatusEvent,
  type LeaderboardUpdateEvent,
  type PredictionResultEvent,
  type PredictionUpdateEvent,
} from '@krikbuzz/shared';
import type { StreamConnectionState } from '@/data/mock/types';
import { calculateReconnectDelayMs, getWebSocketBaseUrl } from '@/lib/api/matches';

const MAX_SEEN_EVENTS = 500;
const MAX_RECONNECT_ATTEMPTS = 6;

export type NonBallRealtimeEvent =
  | PredictionUpdateEvent
  | PredictionResultEvent
  | LeaderboardUpdateEvent
  | ChatMessageEvent
  | CommentaryEvent
  | CommentaryStatusEvent;

/**
 * Builds a deterministic deduplication key for non-ball match events so repeated
 * Redis / WebSocket deliveries are processed at most once.
 */
export function buildRealtimeEventKey(event: NonBallRealtimeEvent): string {
  switch (event.type) {
    case 'prediction_update':
      return `prediction_update:${event.matchId}:${event.innings}:${event.over}:${event.totalPredictions}:${event.timestamp}`;
    case 'prediction_result':
      return `prediction_result:${event.matchId}:${event.innings}:${event.over}:${event.actualRuns}:${event.scoredCount}`;
    case 'leaderboard_update':
      return `leaderboard_update:${event.matchId}:${event.innings}:${event.over}:${event.timestamp}:${event.entries.map((e) => `${e.userId}:${e.totalPoints}`).join(',')}`;
    case 'chat_message':
      return `chat_message:${event.matchId}:${event.id}`;
    case 'commentary':
      return `commentary:${event.matchId}:${event.seq}:${event.commentaryId}`;
    case 'commentary_status':
      return `commentary_status:${event.matchId}:${event.provider}:${event.state}:${event.providers.gemini}:${event.providers.groq}:${event.retryAt ?? ''}:${event.timestamp}`;
  }
}

export function parseNonBallRealtimeEvent(raw: string): NonBallRealtimeEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }

  const upd = predictionUpdateEventSchema.safeParse(json);
  if (upd.success) return upd.data;

  const res = predictionResultEventSchema.safeParse(json);
  if (res.success) return res.data;

  const lb = leaderboardUpdateEventSchema.safeParse(json);
  if (lb.success) return lb.data;

  const chat = chatMessageEventSchema.safeParse(json);
  if (chat.success) return chat.data;

  const comm = commentaryEventSchema.safeParse(json);
  if (comm.success) return comm.data;

  const commStatus = commentaryStatusEventSchema.safeParse(json);
  if (commStatus.success) return commStatus.data;

  return null;
}

export interface UseMatchRealtimeEventsOptions {
  readonly matchId: string;
  readonly onPredictionUpdate?: (event: PredictionUpdateEvent) => void;
  readonly onPredictionResult?: (event: PredictionResultEvent) => void;
  readonly onLeaderboardUpdate?: (event: LeaderboardUpdateEvent) => void;
  readonly onChatMessage?: (event: ChatMessageEvent) => void;
  readonly onCommentary?: (event: CommentaryEvent) => void;
  readonly onCommentaryStatus?: (event: CommentaryStatusEvent) => void;
  readonly onReconnect?: () => Promise<void> | void;
}

export interface UseMatchRealtimeEventsResult {
  readonly connectionState: StreamConnectionState;
  readonly reconnectNow: () => void;
}

/**
 * Subscribes to non-ball match events (`prediction_update`, `prediction_result`,
 * `leaderboard_update`, `chat_message`, `commentary`) with:
 * - Automatic exponential backoff + jitter reconnection
 * - Automatic HTTP reconciliation callback on every successful reconnection
 * - Bounded event-identity deduplication
 * - Full socket/timer cleanup on unmount
 */
export function useMatchRealtimeEvents(
  options: UseMatchRealtimeEventsOptions,
): UseMatchRealtimeEventsResult {
  const {
    matchId,
    onPredictionUpdate,
    onPredictionResult,
    onLeaderboardUpdate,
    onChatMessage,
    onCommentary,
    onCommentaryStatus,
    onReconnect,
  } = options;
  const [connectionState, setConnectionState] = useState<StreamConnectionState>('connecting');
  const [nonce, setNonce] = useState(0);

  const onPredUpdRef = useRef(onPredictionUpdate);
  const onPredResRef = useRef(onPredictionResult);
  const onLbUpdRef = useRef(onLeaderboardUpdate);
  const onChatRef = useRef(onChatMessage);
  const onCommRef = useRef(onCommentary);
  const onCommStatusRef = useRef(onCommentaryStatus);
  const onReconnectRef = useRef(onReconnect);
  onPredUpdRef.current = onPredictionUpdate;
  onPredResRef.current = onPredictionResult;
  onLbUpdRef.current = onLeaderboardUpdate;
  onChatRef.current = onChatMessage;
  onCommRef.current = onCommentary;
  onCommStatusRef.current = onCommentaryStatus;
  onReconnectRef.current = onReconnect;

  const socketRef = useRef<WebSocket | null>(null);
  const seenKeysRef = useRef<Set<string>>(new Set());
  const attemptRef = useRef(0);
  const hasConnectedOnceRef = useRef(false);

  const closeActive = useCallback(() => {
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

  const reconnectNow = useCallback(() => {
    closeActive();
    attemptRef.current = 0;
    setConnectionState('connecting');
    setNonce((n) => n + 1);
  }, [closeActive]);

  useEffect(() => {
    let isActive = true;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const recordKey = (key: string): boolean => {
      const seen = seenKeysRef.current;
      if (seen.has(key)) return false;
      seen.add(key);
      if (seen.size > MAX_SEEN_EVENTS) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      return true;
    };

    const connect = () => {
      if (!isActive) return;

      closeActive();

      const wsUrl = `${getWebSocketBaseUrl()}?matchId=${encodeURIComponent(matchId)}&since=0`;
      let thisSocket: WebSocket;
      try {
        thisSocket = new WebSocket(wsUrl);
      } catch {
        setConnectionState('disconnected');
        return;
      }
      socketRef.current = thisSocket;

      thisSocket.onopen = () => {
        if (!isActive || socketRef.current !== thisSocket) return;
        const isReconnect = hasConnectedOnceRef.current;
        hasConnectedOnceRef.current = true;
        attemptRef.current = 0;

        if (isReconnect && onReconnectRef.current) {
          setConnectionState('recovering');
          void Promise.resolve(onReconnectRef.current()).finally(() => {
            if (
              isActive &&
              socketRef.current === thisSocket &&
              thisSocket.readyState === WebSocket.OPEN
            ) {
              setConnectionState('connected');
            }
          });
        } else {
          setConnectionState('connected');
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
          return;
        }
        const parsed = parseNonBallRealtimeEvent(messageEvent.data);
        if (!parsed) return;

        const key = buildRealtimeEventKey(parsed);
        if (!recordKey(key)) return;

        switch (parsed.type) {
          case 'prediction_update':
            onPredUpdRef.current?.(parsed);
            break;
          case 'prediction_result':
            onPredResRef.current?.(parsed);
            break;
          case 'leaderboard_update':
            onLbUpdRef.current?.(parsed);
            break;
          case 'chat_message':
            onChatRef.current?.(parsed);
            break;
          case 'commentary':
            onCommRef.current?.(parsed);
            break;
          case 'commentary_status':
            onCommStatusRef.current?.(parsed);
            break;
        }
      };

      thisSocket.onerror = () => {
        // Reconnect scheduling happens cleanly in `onclose`.
      };

      thisSocket.onclose = () => {
        if (!isActive || socketRef.current !== thisSocket) return;
        socketRef.current = null;
        const browserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        if (browserOffline) {
          setConnectionState('disconnected');
          return;
        }
        const attempt = attemptRef.current;
        attemptRef.current = attempt + 1;
        setConnectionState(attempt >= MAX_RECONNECT_ATTEMPTS ? 'disconnected' : 'reconnecting');
        // Keep bounded background retries capped at 10s while online so transient outages
        // always recover automatically without requiring a manual page refresh.
        const delayMs = calculateReconnectDelayMs(Math.min(attempt, MAX_RECONNECT_ATTEMPTS));
        reconnectTimer = setTimeout(() => {
          connect();
        }, delayMs);
      };
    };

    const handleOffline = () => {
      if (!isActive) return;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      closeActive();
      setConnectionState('disconnected');
    };

    const triggerReconnect = () => {
      if (!isActive) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (socketRef.current?.readyState === WebSocket.OPEN) return;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      attemptRef.current = 0;
      setConnectionState('connecting');
      connect();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        triggerReconnect();
      }
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', triggerReconnect);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    connect();

    return () => {
      isActive = false;
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', triggerReconnect);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      closeActive();
    };
  }, [matchId, nonce, closeActive]);

  return { connectionState, reconnectNow };
}
