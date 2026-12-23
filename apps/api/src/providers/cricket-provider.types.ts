import type {
  DataFreshnessStatus,
  ExtraType,
  MatchCategory,
  MatchFormat,
  MatchStatus,
  WicketType,
} from '@krikbuzz/shared';

export interface ProviderTeam {
  readonly id: string;
  readonly name: string;
  readonly shortName: string;
  readonly logoUrl: string | null;
}

export interface ProviderInningsSummary {
  readonly inningsNumber: number;
  readonly teamId: string;
  readonly teamName: string;
  readonly runs: number;
  readonly wickets: number;
  readonly legalBalls: number;
  readonly overs: string;
  readonly extras: number;
}

export interface ProviderMatchSummary {
  readonly provider: string;
  readonly providerMatchId: string;
  readonly name: string;
  readonly status: MatchStatus;
  readonly statusText: string;
  readonly format: MatchFormat;
  readonly category: MatchCategory;
  readonly seriesId: string | null;
  readonly seriesName: string | null;
  readonly venue: string | null;
  readonly tossSummary: string | null;
  readonly homeTeam: ProviderTeam;
  readonly awayTeam: ProviderTeam;
  readonly innings: ProviderInningsSummary[];
  readonly currentInnings: number;
  readonly targetRuns: number | null;
  readonly resultSummary: string | null;
  readonly startingAt: string | null;
  readonly providerUpdatedAt: string | null;
  readonly freshnessStatus: DataFreshnessStatus;
  readonly hasBallByBall: boolean;
}

export interface ProviderBatterLine {
  readonly playerId: string;
  readonly name: string;
  readonly inningsNumber: number;
  readonly teamName: string;
  readonly runs: number;
  readonly balls: number;
  readonly fours: number;
  readonly sixes: number;
  readonly strikeRate: number;
  readonly isNotOut: boolean;
  readonly isOnStrike: boolean;
  readonly dismissal: string | null;
  readonly fallOfWicketScore: number | null;
  readonly fallOfWicketOver: string | null;
}

export interface ProviderBowlerLine {
  readonly playerId: string;
  readonly name: string;
  readonly inningsNumber: number;
  readonly teamName: string;
  readonly overs: string;
  readonly legalBalls: number;
  readonly maidens: number;
  readonly runsConceded: number;
  readonly wickets: number;
  readonly wides: number;
  readonly noBalls: number;
  readonly economy: number;
}

export interface ProviderDelivery {
  readonly sourceEventId: string;
  readonly providerMatchId: string;
  readonly inningsNumber: number;
  readonly overNumber: number;
  readonly ballNumber: number;
  readonly runsBat: number;
  readonly extras: number;
  readonly totalRuns: number;
  readonly extraType: ExtraType;
  readonly isLegal: boolean;
  readonly isWicket: boolean;
  readonly wicketType: WicketType | null;
  readonly batter: string;
  readonly nonStriker: string | null;
  readonly dismissedBatter: string | null;
  readonly bowler: string;
  readonly commentaryText: string | null;
  readonly sourceTimestamp: string | null;
}

export interface ProviderPlayingXIPlayer {
  readonly playerId: string;
  readonly name: string;
  readonly teamId: string;
  readonly teamName: string;
  readonly role: string | null;
  readonly isCaptain: boolean;
  readonly isWicketkeeper: boolean;
  readonly isSubstitute: boolean;
}

export interface ProviderCommentaryEntry {
  readonly sourceEventId: string;
  readonly inningsNumber: number;
  readonly overNumber: number;
  readonly ballNumber: number;
  readonly text: string;
  readonly isWicket: boolean;
  readonly sourceTimestamp: string | null;
}

export interface ProviderPlayerProfile {
  readonly providerPlayerId: string;
  readonly name: string;
  readonly fullName: string;
  readonly country: string | null;
  readonly imageUrl: string | null;
  readonly role: string | null;
  readonly battingStyle: string | null;
  readonly bowlingStyle: string | null;
  readonly dateOfBirth: string | null;
}

export interface ProviderPlayerStatLine {
  readonly format: string;
  readonly matches: number;
  readonly innings: number;
  readonly runs: number;
  readonly battingAverage: number | null;
  readonly strikeRate: number | null;
  readonly wickets: number;
  readonly bowlingAverage: number | null;
  readonly economy: number | null;
}

export interface ProviderSeriesDetails {
  readonly providerSeriesId: string;
  readonly name: string;
  readonly category: MatchCategory;
  readonly seasonId: string | null;
  readonly seasonName: string | null;
  readonly logoUrl: string | null;
}

export interface ProviderStandingRow {
  readonly position: number;
  readonly teamId: string;
  readonly teamName: string;
  readonly played: number;
  readonly won: number;
  readonly lost: number;
  readonly draw: number;
  readonly noResult: number;
  readonly points: number;
  readonly netRunRate: number | null;
}

export interface ProviderScorecardPayload {
  readonly match: ProviderMatchSummary;
  readonly batting: ProviderBatterLine[];
  readonly bowling: ProviderBowlerLine[];
  readonly fallOfWickets: {
    readonly inningsNumber: number;
    readonly wicketNumber: number;
    readonly score: number;
    readonly over: string;
    readonly batter: string;
  }[];
}

export interface CricketProviderCapabilities {
  readonly configured: boolean;
  readonly provider: string;
  readonly supportsBallByBall: boolean;
  readonly supportsCommentary: boolean;
  readonly supportsPlayingXI: boolean;
  readonly supportsStandings: boolean;
  readonly message: string;
}

export interface CricketDataProvider {
  readonly name: string;
  getCapabilities(): CricketProviderCapabilities;
  getLiveMatches(): Promise<ProviderMatchSummary[]>;
  getUpcomingMatches(): Promise<ProviderMatchSummary[]>;
  getRecentMatches(): Promise<ProviderMatchSummary[]>;
  getMatchDetails(providerMatchId: string): Promise<ProviderMatchSummary>;
  getScorecard(providerMatchId: string): Promise<ProviderScorecardPayload>;
  getBallByBall(providerMatchId: string): Promise<ProviderDelivery[]>;
  getCommentary(providerMatchId: string): Promise<ProviderCommentaryEntry[]>;
  getPlayingXI(providerMatchId: string): Promise<ProviderPlayingXIPlayer[]>;
  getPlayerProfile(providerPlayerId: string): Promise<ProviderPlayerProfile>;
  getPlayerStats(providerPlayerId: string): Promise<ProviderPlayerStatLine[]>;
  getSeriesDetails(providerSeriesId: string): Promise<ProviderSeriesDetails>;
  getSeriesStandings(providerSeriesId: string): Promise<ProviderStandingRow[]>;
}

export class CricketProviderError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly retryable: boolean;

  constructor(statusCode: number, code: string, message: string, retryable = false) {
    super(message);
    this.name = 'CricketProviderError';
    this.statusCode = statusCode;
    this.code = code;
    this.retryable = retryable;
  }
}

export function isConfiguredCricketApiKey(value: string | undefined): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  if (trimmed.length < 8) return false;
  return !/change_me|placeholder|your_api_key/i.test(trimmed);
}

export function computeFreshnessStatus(params: {
  readonly matchStatus: MatchStatus;
  readonly providerUpdatedAt: Date | null;
  readonly lastSyncedAt: Date | null;
  readonly syncFailed?: boolean;
  readonly now?: Date;
}): DataFreshnessStatus {
  if (params.matchStatus === 'completed' || params.matchStatus === 'abandoned') {
    return 'completed';
  }
  if (params.syncFailed) {
    return params.lastSyncedAt ? 'stale' : 'unavailable';
  }
  const ref = params.lastSyncedAt ?? params.providerUpdatedAt;
  if (!ref) {
    return 'unavailable';
  }
  const ageMs = (params.now ?? new Date()).getTime() - ref.getTime();
  if (ageMs <= 60_000) return 'live';
  if (ageMs <= 180_000) return 'delayed';
  return 'stale';
}
