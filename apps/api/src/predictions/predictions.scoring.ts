import type { LeaderboardEntry, PredictionBucket, PredictionStatus } from '@krikbuzz/shared';

export type PrismaPredictionBucketEnum = 'ZERO_TO_FIVE' | 'SIX_TO_TEN' | 'ELEVEN_PLUS';

export const PREDICTION_POINTS = {
  exact: 10,
  adjacent: 3,
  missed: 0,
} as const;

export function toPrismaBucket(bucket: PredictionBucket): PrismaPredictionBucketEnum {
  switch (bucket) {
    case '0-5':
      return 'ZERO_TO_FIVE';
    case '6-10':
      return 'SIX_TO_TEN';
    case '11+':
      return 'ELEVEN_PLUS';
  }
}

export function fromPrismaBucket(value: PrismaPredictionBucketEnum): PredictionBucket {
  switch (value) {
    case 'ZERO_TO_FIVE':
      return '0-5';
    case 'SIX_TO_TEN':
      return '6-10';
    case 'ELEVEN_PLUS':
      return '11+';
  }
}

/**
 * Maps actual total runs in a completed over to its canonical prediction bucket.
 * - 0..5   -> '0-5'
 * - 6..10  -> '6-10'
 * - 11+    -> '11+'
 */
export function classifyRunsBucket(actualRuns: number): PredictionBucket {
  const safeRuns = Math.max(0, Math.trunc(actualRuns));
  if (safeRuns <= 5) return '0-5';
  if (safeRuns <= 10) return '6-10';
  return '11+';
}

const BUCKET_INDEX: Readonly<Record<PredictionBucket, number>> = {
  '0-5': 0,
  '6-10': 1,
  '11+': 2,
};

/**
 * Scores a single prediction against actual total runs scored in the target over.
 * - Exact bucket:    10 points ('exact')
 * - Adjacent bucket:  3 points ('adjacent')
 * - Incorrect bucket: 0 points ('missed')
 */
export function scorePredictionBucket(
  predicted: PredictionBucket,
  actualRuns: number,
): {
  readonly status: Exclude<PredictionStatus, 'pending'>;
  readonly points: 10 | 3 | 0;
  readonly winningBucket: PredictionBucket;
} {
  const winningBucket = classifyRunsBucket(actualRuns);
  const distance = Math.abs(BUCKET_INDEX[predicted] - BUCKET_INDEX[winningBucket]);

  if (distance === 0) {
    return { status: 'exact', points: PREDICTION_POINTS.exact, winningBucket };
  }
  if (distance === 1) {
    return { status: 'adjacent', points: PREDICTION_POINTS.adjacent, winningBucket };
  }
  return { status: 'missed', points: PREDICTION_POINTS.missed, winningBucket };
}

/**
 * Calculates exact-hit accuracy percentage safely (0 when totalScored is 0).
 */
export function calculateAccuracyPercent(correctPredictions: number, totalScored: number): number {
  if (totalScored <= 0) return 0;
  return Math.round((correctPredictions / totalScored) * 10_000) / 100;
}

export interface OverDeliveryLike {
  readonly overNumber: number;
  readonly totalRuns: number;
  readonly isLegal: boolean;
}

export interface OverSummary {
  readonly targetOver: number;
  readonly zeroBasedOver: number;
  readonly totalDeliveries: number;
  readonly legalBalls: number;
  readonly totalRuns: number;
  readonly hasStarted: boolean;
  readonly isComplete: boolean;
}

/**
 * Computes authoritative over status and total runs from persisted deliveries.
 *
 * `targetOver` is 1-based (Over 1 maps to Ball.overNumber = 0).
 * - `hasStarted`: true once ANY delivery (including wides/no-balls) is committed.
 * - `isComplete`: true strictly when 6 legal deliveries have been bowled.
 * - `totalRuns`: sum of `totalRuns` (bat runs + wides + no-balls + byes + leg-byes).
 */
export function computeOverSummary(
  balls: readonly OverDeliveryLike[],
  targetOver: number,
): OverSummary {
  const zeroBasedOver = targetOver - 1;
  let totalDeliveries = 0;
  let legalBalls = 0;
  let totalRuns = 0;

  for (const ball of balls) {
    if (ball.overNumber !== zeroBasedOver) continue;
    totalDeliveries += 1;
    if (ball.isLegal) {
      legalBalls += 1;
    }
    totalRuns += ball.totalRuns;
  }

  return {
    targetOver,
    zeroBasedOver,
    totalDeliveries,
    legalBalls,
    totalRuns,
    hasStarted: totalDeliveries > 0,
    isComplete: legalBalls >= 6,
  };
}

export interface RawLeaderboardAggregate {
  readonly userId: string;
  readonly displayName: string;
  readonly totalPoints: number;
  readonly correctPredictions: number;
  readonly totalScored: number;
  readonly lastScoreAt: Date | null;
}

/**
 * Deterministic leaderboard ranking:
 * 1. Higher total points first.
 * 2. More exact/correct predictions first.
 * 3. Earlier achievement timestamp of the final scored prediction first.
 * 4. Stable userId tie-breaker.
 */
export function rankLeaderboardEntries(
  aggregates: readonly RawLeaderboardAggregate[],
): LeaderboardEntry[] {
  const sorted = [...aggregates].sort((a, b) => {
    if (b.totalPoints !== a.totalPoints) {
      return b.totalPoints - a.totalPoints;
    }
    if (b.correctPredictions !== a.correctPredictions) {
      return b.correctPredictions - a.correctPredictions;
    }
    const aTime = a.lastScoreAt ? a.lastScoreAt.getTime() : Number.MAX_SAFE_INTEGER;
    const bTime = b.lastScoreAt ? b.lastScoreAt.getTime() : Number.MAX_SAFE_INTEGER;
    if (aTime !== bTime) {
      return aTime - bTime;
    }
    return a.userId.localeCompare(b.userId);
  });

  return sorted.map((row, idx) => ({
    rank: idx + 1,
    userId: row.userId,
    displayName: row.displayName,
    totalPoints: row.totalPoints,
    correctPredictions: row.correctPredictions,
    totalScored: row.totalScored,
    accuracyPercent: calculateAccuracyPercent(row.correctPredictions, row.totalScored),
  }));
}
