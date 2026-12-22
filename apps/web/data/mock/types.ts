import type {
  BallEvent,
  ChatModerationStatus,
  Match,
  PredictionBucket,
  UserRole,
} from '@krikbuzz/shared';

export type ConnectionState = 'live' | 'connecting' | 'reconnecting' | 'offline';
export type StreamConnectionState =
  'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'recovering';

export interface MockTeamVisual {
  readonly id: string;
  readonly name: string;
  readonly shortName: string;
  readonly city: string;
  readonly accentHex: string;
}

export interface MockBatterStat {
  readonly id: string;
  readonly name: string;
  readonly roleTag: 'C' | 'WK' | '';
  readonly isOnStrike: boolean;
  readonly runs: number;
  readonly balls: number;
  readonly fours: number;
  readonly sixes: number;
  readonly strikeRate: string;
  readonly status: 'batting' | 'out';
  readonly dismissal?: string;
}

export interface MockBowlerStat {
  readonly id: string;
  readonly name: string;
  readonly isCurrent: boolean;
  readonly overs: string;
  readonly maidens: number;
  readonly runs: number;
  readonly wickets: number;
  readonly economy: string;
}

export interface MockOverSummary {
  readonly overNumber: number;
  readonly bowlerName: string;
  readonly runsInOver: number;
  readonly wicketsInOver: number;
  readonly scoreAfterOver: string;
  readonly deliveries: readonly BallEvent[];
}

export interface MockCommentaryEntry {
  readonly id: string;
  readonly overBall: string;
  readonly tone: 'standard' | 'boundary' | 'wicket' | 'analysis';
  readonly headline: string;
  readonly text: string;
  readonly generatedAtLabel: string;
}

export interface MockMatchCentreData {
  readonly match: Match;
  readonly homeVisual: MockTeamVisual;
  readonly awayVisual: MockTeamVisual;
  readonly tossSummary: string;
  readonly inningsLabel: string;
  readonly battingScore: {
    readonly teamId: string;
    readonly teamShortName: string;
    readonly runs: number;
    readonly wickets: number;
    readonly overs: string;
    readonly runRate: string;
    readonly targetRuns: number;
    readonly requiredRunRate: string;
    readonly equation: string;
    readonly projectedScore?: string;
  };
  readonly firstInningsScore: {
    readonly teamShortName: string;
    readonly runs: number;
    readonly wickets: number;
    readonly overs: string;
  };
  readonly partnership: string;
  readonly batters: readonly MockBatterStat[];
  readonly bowlers: readonly MockBowlerStat[];
  readonly recentOvers: readonly MockOverSummary[];
  readonly aiCommentary: readonly MockCommentaryEntry[];
}

export interface MockPredictionHistoryItem {
  readonly id: string;
  readonly overNumber: number;
  readonly selectedBucket: PredictionBucket;
  readonly actualRuns?: number;
  readonly status: 'locked' | 'settled_correct' | 'settled_miss';
  readonly pointsAwarded: number;
}

export interface MockPredictionDistribution {
  readonly bucket: PredictionBucket;
  readonly label: string;
  readonly description: string;
  readonly communityPercent: number;
  readonly multiplier: string;
}

export interface MockLeaderboardEntry {
  readonly rank: number;
  readonly userId: string;
  readonly displayName: string;
  readonly initials: string;
  readonly role: UserRole;
  readonly points: number;
  readonly correctPredictions: number;
  readonly totalPredictions: number;
  readonly accuracyPercent: number;
  readonly streak: number;
  readonly isCurrentUser: boolean;
}

export interface MockChatEntry {
  readonly id: string;
  readonly authorName: string;
  readonly authorInitials: string;
  readonly authorRole: UserRole;
  readonly content: string;
  readonly timestampLabel: string;
  readonly moderationStatus: ChatModerationStatus;
  readonly moderationNote?: string;
}

export interface MockAskExchange {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly content: string;
  readonly timestampLabel: string;
  readonly contextTag?: string;
  readonly status?: 'ok' | 'error';
}
