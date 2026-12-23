import { describe, expect, it } from 'vitest';
import { submitPredictionRequestSchema } from '@krikbuzz/shared';
import {
  calculateAccuracyPercent,
  classifyRunsBucket,
  computeOverSummary,
  rankLeaderboardEntries,
  scorePredictionBucket,
} from '../src/predictions/predictions.scoring.js';

describe('Phase 6 — Prediction & Leaderboard unit tests', () => {
  it('validates prediction submission payloads strictly and rejects injected fields', () => {
    expect(
      submitPredictionRequestSchema.safeParse({ innings: 1, over: 6, bucket: '6-10' }).success,
    ).toBe(true);
    expect(
      submitPredictionRequestSchema.safeParse({ innings: 1, over: 6, bucket: '12+' }).success,
    ).toBe(false);
    expect(
      submitPredictionRequestSchema.safeParse({ innings: 3, over: 1, bucket: '0-5' }).success,
    ).toBe(false);
    expect(
      submitPredictionRequestSchema.safeParse({ innings: 1, over: 0, bucket: '0-5' }).success,
    ).toBe(false);
    expect(
      submitPredictionRequestSchema.safeParse({
        innings: 1,
        over: 1,
        bucket: '0-5',
        pointsAwarded: 10,
      }).success,
    ).toBe(false);
  });

  it('classifies run bucket boundaries accurately', () => {
    expect(classifyRunsBucket(0)).toBe('0-5');
    expect(classifyRunsBucket(5)).toBe('0-5');
    expect(classifyRunsBucket(6)).toBe('6-10');
    expect(classifyRunsBucket(10)).toBe('6-10');
    expect(classifyRunsBucket(11)).toBe('11+');
    expect(classifyRunsBucket(24)).toBe('11+');
  });

  it('scores exact (10), adjacent (3), and incorrect (0) predictions per specification', () => {
    // Actual runs = 4 (bucket 0-5)
    expect(scorePredictionBucket('0-5', 4)).toEqual({
      status: 'exact',
      points: 10,
      winningBucket: '0-5',
    });
    expect(scorePredictionBucket('6-10', 4)).toEqual({
      status: 'adjacent',
      points: 3,
      winningBucket: '0-5',
    });
    expect(scorePredictionBucket('11+', 4)).toEqual({
      status: 'missed',
      points: 0,
      winningBucket: '0-5',
    });

    // Actual runs = 8 (bucket 6-10)
    expect(scorePredictionBucket('6-10', 8)).toEqual({
      status: 'exact',
      points: 10,
      winningBucket: '6-10',
    });
    expect(scorePredictionBucket('0-5', 8)).toEqual({
      status: 'adjacent',
      points: 3,
      winningBucket: '6-10',
    });
    expect(scorePredictionBucket('11+', 8)).toEqual({
      status: 'adjacent',
      points: 3,
      winningBucket: '6-10',
    });

    // Actual runs = 15 (bucket 11+)
    expect(scorePredictionBucket('11+', 15)).toEqual({
      status: 'exact',
      points: 10,
      winningBucket: '11+',
    });
    expect(scorePredictionBucket('6-10', 15)).toEqual({
      status: 'adjacent',
      points: 3,
      winningBucket: '11+',
    });
    expect(scorePredictionBucket('0-5', 15)).toEqual({
      status: 'missed',
      points: 0,
      winningBucket: '11+',
    });
  });

  it('calculates accuracy safely including zero scored predictions', () => {
    expect(calculateAccuracyPercent(0, 0)).toBe(0);
    expect(calculateAccuracyPercent(2, 4)).toBe(50);
    expect(calculateAccuracyPercent(1, 3)).toBe(33.33);
  });

  it('detects over start, legal-ball completion, and includes all extras in actual runs', () => {
    // 1 wide + 5 legal deliveries = 6 records, NOT complete yet!
    const incompleteWithWide = [
      { overNumber: 0, totalRuns: 1, isLegal: false }, // wide
      { overNumber: 0, totalRuns: 1, isLegal: true },
      { overNumber: 0, totalRuns: 0, isLegal: true },
      { overNumber: 0, totalRuns: 2, isLegal: true }, // bye
      { overNumber: 0, totalRuns: 1, isLegal: true }, // leg-bye
      { overNumber: 0, totalRuns: 4, isLegal: true },
    ];
    const mid = computeOverSummary(incompleteWithWide, 1);
    expect(mid.hasStarted).toBe(true);
    expect(mid.isComplete).toBe(false);
    expect(mid.legalBalls).toBe(5);
    expect(mid.totalRuns).toBe(9);

    // Add 1 no-ball (illegal, +2 total) + 6th legal ball (+4) -> complete with 15 runs!
    const completed = [
      ...incompleteWithWide,
      { overNumber: 0, totalRuns: 2, isLegal: false },
      { overNumber: 0, totalRuns: 4, isLegal: true },
      { overNumber: 1, totalRuns: 6, isLegal: true }, // different over — ignored
    ];
    const done = computeOverSummary(completed, 1);
    expect(done.isComplete).toBe(true);
    expect(done.legalBalls).toBe(6);
    expect(done.totalDeliveries).toBe(8);
    expect(done.totalRuns).toBe(15);
  });

  it('ranks leaderboard deterministically by points, exact hits, and earliest finish', () => {
    const ranked = rankLeaderboardEntries([
      {
        userId: 'u-late',
        displayName: 'Late Tie',
        totalPoints: 20,
        correctPredictions: 2,
        totalScored: 2,
        lastScoreAt: new Date('2026-12-23T10:05:00.000Z'),
      },
      {
        userId: 'u-early',
        displayName: 'Early Tie',
        totalPoints: 20,
        correctPredictions: 2,
        totalScored: 2,
        lastScoreAt: new Date('2026-12-23T10:02:00.000Z'),
      },
      {
        userId: 'u-fewer-exact',
        displayName: 'Fewer Exact',
        totalPoints: 20,
        correctPredictions: 1,
        totalScored: 4,
        lastScoreAt: new Date('2026-12-23T10:00:00.000Z'),
      },
      {
        userId: 'u-leader',
        displayName: 'Top Scorer',
        totalPoints: 23,
        correctPredictions: 2,
        totalScored: 3,
        lastScoreAt: new Date('2026-12-23T10:10:00.000Z'),
      },
    ]);

    expect(ranked.map((e) => e.userId)).toEqual(['u-leader', 'u-early', 'u-late', 'u-fewer-exact']);
    expect(ranked.map((e) => e.rank)).toEqual([1, 2, 3, 4]);
    expect(ranked[3]?.accuracyPercent).toBe(25);
  });
});
