import { describe, expect, it } from 'vitest';
import {
  buildRealtimeEventKey,
  parseNonBallRealtimeEvent,
} from '../hooks/use-match-realtime-events';

describe('use-match-realtime-events helpers', () => {
  const matchId = '00000000-0000-0000-0000-000000000001';
  const ts = '2026-12-23T10:00:00.000Z';

  it('parses valid prediction and leaderboard events and ignores ball/invalid payloads', () => {
    const upd = parseNonBallRealtimeEvent(
      JSON.stringify({
        type: 'prediction_update',
        matchId,
        innings: 1,
        over: 2,
        totalPredictions: 5,
        timestamp: ts,
      }),
    );
    expect(upd?.type).toBe('prediction_update');

    const res = parseNonBallRealtimeEvent(
      JSON.stringify({
        type: 'prediction_result',
        matchId,
        innings: 1,
        over: 1,
        actualRuns: 8,
        winningBucket: '6-10',
        scoredCount: 3,
        timestamp: ts,
      }),
    );
    expect(res?.type).toBe('prediction_result');

    const lb = parseNonBallRealtimeEvent(
      JSON.stringify({
        type: 'leaderboard_update',
        matchId,
        innings: 1,
        over: 1,
        entries: [],
        timestamp: ts,
      }),
    );
    expect(lb?.type).toBe('leaderboard_update');

    const chat = parseNonBallRealtimeEvent(
      JSON.stringify({
        type: 'chat_message',
        id: '00000000-0000-0000-0000-000000000099',
        matchId,
        userId: '00000000-0000-0000-0000-000000000042',
        displayName: 'Fan One',
        text: 'Classic cover drive!',
        createdAt: ts,
      }),
    );
    expect(chat?.type).toBe('chat_message');

    // Ball events are handled by useMatchStream, not this hook.
    expect(
      parseNonBallRealtimeEvent(
        JSON.stringify({
          type: 'ball',
          seq: 1,
          matchId,
          innings: 1,
          over: 0,
          ball: 1,
          runs: 4,
          extras: {},
          wicket: false,
          timestamp: ts,
        }),
      ),
    ).toBeNull();
    expect(parseNonBallRealtimeEvent('not-json')).toBeNull();
  });

  it('builds stable deduplication keys for duplicate suppression', () => {
    const evA = {
      type: 'prediction_result' as const,
      matchId,
      innings: 1,
      over: 1,
      actualRuns: 8,
      winningBucket: '6-10' as const,
      scoredCount: 3,
      timestamp: ts,
    };
    const evADup = { ...evA, timestamp: '2026-12-23T10:00:05.000Z' };
    const evDifferentOver = { ...evA, over: 2 };

    expect(buildRealtimeEventKey(evA)).toBe(buildRealtimeEventKey(evADup));
    expect(buildRealtimeEventKey(evA)).not.toBe(buildRealtimeEventKey(evDifferentOver));

    const chatA = {
      type: 'chat_message' as const,
      id: '00000000-0000-0000-0000-000000000099',
      matchId,
      userId: '00000000-0000-0000-0000-000000000042',
      displayName: 'Fan One',
      text: 'Shot!',
      createdAt: ts,
    };
    expect(buildRealtimeEventKey(chatA)).toBe(
      buildRealtimeEventKey({ ...chatA, createdAt: '2026-12-23T10:01:00.000Z' }),
    );
  });
});
