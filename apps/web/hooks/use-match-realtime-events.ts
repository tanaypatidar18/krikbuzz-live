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

  const seenKeysRef = useRef<Set<string>>(new Set());
  const attemptRef = useRef(0);
  const hasConnectedOnceRef = useRef(false);

  const reconnectNow = useCallback(() => {
    attemptRef.current = 0;
    setConnectionState('connecting');
    setNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | null = null;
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
      if (disposed) return;

      const wsUrl = `${getWebSocketBaseUrl()}?matchId=${encodeURIComponent(matchId)}&since=0`;
      try {
        socket = new WebSocket(wsUrl);
      } catch {
        setConnectionState('disconnected');
        return;
      }

      socket.onopen = () => {
        if (disposed) return;
        const isReconnect = hasConnectedOnceRef.current;
        hasConnectedOnceRef.current = true;
        attemptRef.current = 0;

        if (isReconnect && onReconnectRef.current) {
          setConnectionState('recovering');
          void Promise.resolve(onReconnectRef.current()).finally(() => {
            if (!disposed && socket && socket.readyState === WebSocket.OPEN) {
              setConnectionState('connected');
            }
          });
        } else {
          setConnectionState('connected');
        }
      };

      socket.onmessage = (messageEvent) => {
        if (disposed || typeof messageEvent.data !== 'string') return;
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

      socket.onerror = () => {
        // Reconnect scheduling happens cleanly in `onclose`.
      };

      socket.onclose = () => {
        if (disposed) return;
        const attempt = attemptRef.current;
        if (attempt >= MAX_RECONNECT_ATTEMPTS) {
          setConnectionState('disconnected');
          return;
        }
        attemptRef.current = attempt + 1;
        setConnectionState('reconnecting');
        const delayMs = calculateReconnectDelayMs(attempt);
        reconnectTimer = setTimeout(() => {
          connect();
        }, delayMs);
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        socket.close();
      }
    };
  }, [matchId, nonce]);

  return { connectionState, reconnectNow };
}
