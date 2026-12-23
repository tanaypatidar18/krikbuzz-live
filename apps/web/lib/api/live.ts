import {
  apiErrorResponseSchema,
  liveProviderStatusSchema,
  realMatchSummarySchema,
  type LiveProviderStatus,
  type RealMatchSummary,
} from '@krikbuzz/shared';
import { getPublicEnv } from '@/lib/env';

function getApiBaseUrl(): string {
  return getPublicEnv().NEXT_PUBLIC_API_BASE_URL.replace(/\/+$/, '');
}

export class LiveApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'LiveApiError';
    this.status = status;
    this.code = code;
  }
}

async function toLiveError(response: Response): Promise<LiveApiError> {
  try {
    const raw: unknown = await response.json();
    const parsed = apiErrorResponseSchema.safeParse(raw);
    if (parsed.success) {
      return new LiveApiError(response.status, parsed.data.error.code, parsed.data.error.message);
    }
  } catch {
    // Non-JSON response
  }
  return new LiveApiError(
    response.status,
    'LIVE_API_ERROR',
    'Unable to load real cricket data right now.',
  );
}

export interface LiveMatchesResponse {
  readonly providerStatus: LiveProviderStatus;
  readonly matches: RealMatchSummary[];
  readonly lastUpdatedAt: string | null;
}

export interface RealBatterLine {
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

export interface RealBowlerLine {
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

export interface RealScorecardResponse {
  readonly match: RealMatchSummary;
  readonly batting: RealBatterLine[];
  readonly bowling: RealBowlerLine[];
  readonly fallOfWickets: {
    readonly inningsNumber: number;
    readonly wicketNumber: number;
    readonly score: number;
    readonly over: string;
    readonly batter: string;
  }[];
}

export interface RealPlayingXIPlayer {
  readonly playerId: string;
  readonly name: string;
  readonly teamId: string;
  readonly teamName: string;
  readonly role: string | null;
  readonly isCaptain: boolean;
  readonly isWicketkeeper: boolean;
  readonly isSubstitute: boolean;
}

export interface RealDelivery {
  readonly sourceEventId: string;
  readonly providerMatchId: string;
  readonly inningsNumber: number;
  readonly overNumber: number;
  readonly ballNumber: number;
  readonly runsBat: number;
  readonly extras: number;
  readonly totalRuns: number;
  readonly extraType: string;
  readonly isLegal: boolean;
  readonly isWicket: boolean;
  readonly wicketType: string | null;
  readonly batter: string;
  readonly nonStriker: string | null;
  readonly dismissedBatter: string | null;
  readonly bowler: string;
  readonly commentaryText: string | null;
  readonly sourceTimestamp: string | null;
}

export async function fetchLiveMatchesApi(params: {
  readonly filter?: 'live' | 'upcoming' | 'recent';
  readonly format?: 'all' | 'T20' | 'ODI' | 'TEST';
  readonly category?: 'all' | 'international' | 'domestic';
  readonly signal?: AbortSignal;
}): Promise<LiveMatchesResponse> {
  const qs = new URLSearchParams();
  if (params.filter) qs.set('filter', params.filter);
  if (params.format) qs.set('format', params.format);
  if (params.category) qs.set('category', params.category);

  const init: RequestInit = { method: 'GET', cache: 'no-store' };
  if (params.signal) init.signal = params.signal;

  const response = await fetch(`${getApiBaseUrl()}/api/live/matches?${qs.toString()}`, init);
  if (!response.ok) throw await toLiveError(response);
  const raw = (await response.json()) as {
    providerStatus: unknown;
    matches: unknown[];
    lastUpdatedAt?: string | null;
  };
  return {
    providerStatus: liveProviderStatusSchema.parse(raw.providerStatus),
    matches: Array.isArray(raw.matches)
      ? raw.matches.map((m) => realMatchSummarySchema.parse(m))
      : [],
    lastUpdatedAt: raw.lastUpdatedAt ?? null,
  };
}

export async function fetchRealScorecardApi(
  providerMatchId: string,
  signal?: AbortSignal,
): Promise<RealScorecardResponse> {
  const init: RequestInit = { method: 'GET', cache: 'no-store' };
  if (signal) init.signal = signal;
  const response = await fetch(
    `${getApiBaseUrl()}/api/live/matches/${encodeURIComponent(providerMatchId)}/scorecard`,
    init,
  );
  if (!response.ok) throw await toLiveError(response);
  return (await response.json()) as RealScorecardResponse;
}

export async function fetchRealBallsApi(
  providerMatchId: string,
  signal?: AbortSignal,
): Promise<RealDelivery[]> {
  const init: RequestInit = { method: 'GET', cache: 'no-store' };
  if (signal) init.signal = signal;
  const response = await fetch(
    `${getApiBaseUrl()}/api/live/matches/${encodeURIComponent(providerMatchId)}/balls`,
    init,
  );
  if (!response.ok) throw await toLiveError(response);
  const raw = (await response.json()) as { balls?: RealDelivery[] };
  return Array.isArray(raw.balls) ? raw.balls : [];
}

export async function fetchRealPlayingXIApi(
  providerMatchId: string,
  signal?: AbortSignal,
): Promise<RealPlayingXIPlayer[]> {
  const init: RequestInit = { method: 'GET', cache: 'no-store' };
  if (signal) init.signal = signal;
  const response = await fetch(
    `${getApiBaseUrl()}/api/live/matches/${encodeURIComponent(providerMatchId)}/playing-xi`,
    init,
  );
  if (!response.ok) throw await toLiveError(response);
  const raw = (await response.json()) as { players?: RealPlayingXIPlayer[] };
  return Array.isArray(raw.players) ? raw.players : [];
}
