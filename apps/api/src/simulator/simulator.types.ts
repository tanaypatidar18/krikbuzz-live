export type MatchStatus =
  'scheduled' | 'live' | 'innings_break' | 'paused' | 'completed' | 'abandoned';

export type InningsStatus = 'not_started' | 'in_progress' | 'completed';

export type BallExtraType = 'none' | 'wide' | 'no_ball' | 'bye' | 'leg_bye';

export type WicketType =
  | 'bowled'
  | 'caught'
  | 'lbw'
  | 'run_out'
  | 'stumped'
  | 'hit_wicket'
  | 'retired_hurt'
  | 'obstructing_field';

export interface StoredMatchRecord {
  readonly id: string;
  readonly slug: string | null;
  readonly mode?: 'real' | 'demo';
  readonly name: string;
  readonly status: MatchStatus;
  readonly homeTeam: string;
  readonly awayTeam: string;
  readonly oversPerInnings: number;
  readonly maxWickets: number;
  readonly targetRuns: number | null;
  readonly resultSummary: string | null;
  readonly currentInnings: number;
  readonly currentCycle: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface StoredInningsRecord {
  readonly id: string;
  readonly matchId: string;
  readonly inningsNumber: number;
  readonly battingTeam: string;
  readonly status: InningsStatus;
  readonly createdAt: Date;
}

export interface StoredBallRecord {
  readonly id: string;
  readonly matchId: string;
  readonly inningsId: string;
  readonly seq: number;
  readonly overNumber: number;
  readonly ballNumber: number;
  readonly runsBat: number;
  readonly extras: number;
  readonly extraType: BallExtraType;
  readonly totalRuns: number;
  readonly isLegal: boolean;
  readonly isWicket: boolean;
  readonly wicketType: WicketType | null;
  readonly batter: string;
  readonly nonStriker: string | null;
  readonly dismissedBatter: string | null;
  readonly bowler: string;
  readonly createdAt: Date;
}

export interface DeliveryDraft {
  readonly inningsId: string;
  readonly inningsNumber: number;
  readonly seq: number;
  readonly overNumber: number;
  readonly ballNumber: number;
  readonly runsBat: number;
  readonly extras: number;
  readonly extraType: BallExtraType;
  readonly totalRuns: number;
  readonly isLegal: boolean;
  readonly isWicket: boolean;
  readonly wicketType: WicketType | null;
  readonly batter: string;
  readonly nonStriker: string;
  readonly dismissedBatter: string | null;
  readonly bowler: string;
}

export interface BatterStats {
  readonly name: string;
  readonly runs: number;
  readonly balls: number;
  readonly fours: number;
  readonly sixes: number;
  readonly strikeRate: number;
  readonly status: 'batting' | 'out' | 'retired_hurt';
  readonly isOnStrike: boolean;
  readonly dismissal: string | null;
}

export interface BowlerStats {
  readonly name: string;
  readonly legalBalls: number;
  readonly overs: string;
  readonly maidens: number;
  readonly runsConceded: number;
  readonly wickets: number;
  readonly extrasConceded: number;
  readonly economy: number;
  readonly isCurrent: boolean;
}

export interface InningsScoreboard {
  readonly id: string;
  readonly inningsNumber: number;
  readonly battingTeam: string;
  readonly bowlingTeam: string;
  readonly status: InningsStatus;
  readonly runs: number;
  readonly wickets: number;
  readonly legalBalls: number;
  readonly overs: string;
  readonly extras: number;
  readonly runRate: number;
  readonly striker: string;
  readonly nonStriker: string;
  readonly currentBowler: string;
  readonly nextBatterIndex: number;
  readonly lastCompletedBowler: string | null;
  readonly batters: readonly BatterStats[];
  readonly bowlers: readonly BowlerStats[];
}

export interface ReconstructedMatchScoreboard {
  readonly id: string;
  readonly slug: string | null;
  readonly name: string;
  readonly status: MatchStatus;
  readonly homeTeam: string;
  readonly awayTeam: string;
  readonly oversPerInnings: number;
  readonly maxWickets: number;
  readonly currentInnings: number;
  readonly targetRuns: number | null;
  readonly requiredRuns: number | null;
  readonly ballsRemaining: number | null;
  readonly requiredRunRate: number | null;
  readonly resultSummary: string | null;
  readonly lastSeq: number;
  readonly innings: readonly InningsScoreboard[];
  readonly currentScore: {
    readonly battingTeam: string;
    readonly runs: number;
    readonly wickets: number;
    readonly legalBalls: number;
    readonly overs: string;
    readonly runRate: number;
    readonly currentBatters: readonly BatterStats[];
    readonly currentBowler: BowlerStats | null;
  } | null;
  readonly recentDeliveries: readonly StoredBallRecord[];
}

export interface SimulationStepResult {
  readonly match: ReconstructedMatchScoreboard;
  readonly deliveries: readonly StoredBallRecord[];
  readonly transition: 'delivery' | 'innings_break' | 'match_completed';
}
