import type { MockPredictionDistribution, MockPredictionHistoryItem } from './types';

export const DEMO_ACTIVE_OVER_NUMBER = 18;
export const DEMO_SECONDS_REMAINING_LABEL = 'Locks in 00:42 (demo)';

export const DEMO_PREDICTION_BUCKETS: readonly MockPredictionDistribution[] = [
  {
    bucket: '0-5',
    label: '0–5 runs',
    description: 'Tight defensive over or a wicket swing.',
    communityPercent: 22,
    multiplier: '2.6×',
  },
  {
    bucket: '6-10',
    label: '6–10 runs',
    description: 'Steady strike rotation with a boundary.',
    communityPercent: 46,
    multiplier: '1.8×',
  },
  {
    bucket: '11+',
    label: '11+ runs',
    description: 'Death-over acceleration with big hits.',
    communityPercent: 32,
    multiplier: '2.3×',
  },
] as const;

export const DEMO_PREDICTION_HISTORY: readonly MockPredictionHistoryItem[] = [
  {
    id: 'pred-17',
    overNumber: 17,
    selectedBucket: '11+',
    status: 'locked',
    pointsAwarded: 0,
  },
  {
    id: 'pred-16',
    overNumber: 16,
    selectedBucket: '6-10',
    actualRuns: 9,
    status: 'settled_correct',
    pointsAwarded: 120,
  },
  {
    id: 'pred-15',
    overNumber: 15,
    selectedBucket: '0-5',
    actualRuns: 12,
    status: 'settled_miss',
    pointsAwarded: 0,
  },
  {
    id: 'pred-14',
    overNumber: 14,
    selectedBucket: '11+',
    actualRuns: 14,
    status: 'settled_correct',
    pointsAwarded: 150,
  },
  {
    id: 'pred-13',
    overNumber: 13,
    selectedBucket: '6-10',
    actualRuns: 8,
    status: 'settled_correct',
    pointsAwarded: 120,
  },
] as const;
