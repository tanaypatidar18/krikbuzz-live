import {
  apiErrorResponseSchema,
  leaderboardResponseSchema,
  predictionRecordResponseSchema,
  type LeaderboardResponse,
  type PredictionBucket,
  type PredictionRecordResponse,
  type SubmitPredictionRequest,
} from '@krikbuzz/shared';
import { getApiBaseUrl } from './matches';

export class PredictionApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'PredictionApiError';
    this.status = status;
    this.code = code;
  }
}

export interface OverPredictionResultSummary {
  readonly innings: number;
  readonly over: number;
  readonly actualRuns: number;
  readonly winningBucket: PredictionBucket;
  readonly totalPredictions: number;
  readonly exactCount: number;
  readonly adjacentCount: number;
  readonly missedCount: number;
}

export interface MatchPredictionContext {
  readonly matchId: string;
  readonly matchStatus: string;
  readonly currentInnings: number;
  readonly currentOver: number;
  readonly targetOver: number | null;
  readonly targetOverLocked: boolean;
  readonly oversPerInnings: number;
  readonly results: readonly OverPredictionResultSummary[];
}

export interface UserPredictionStats {
  readonly totalSubmitted: number;
  readonly totalScored: number;
  readonly pendingCount: number;
  readonly exactCount: number;
  readonly adjacentCount: number;
  readonly missedCount: number;
  readonly totalPoints: number;
  readonly accuracyPercent: number;
}

export interface MyPredictionsResponse {
  readonly matchId: string;
  readonly participantType?: 'user' | 'guest';
  readonly participantId?: string | null;
  readonly displayName?: string | null;
  readonly predictions: readonly PredictionRecordResponse[];
  readonly stats: UserPredictionStats;
}

async function toApiError(response: Response): Promise<PredictionApiError> {
  try {
    const json: unknown = await response.json();
    const parsed = apiErrorResponseSchema.safeParse(json);
    if (parsed.success) {
      return new PredictionApiError(
        response.status,
        parsed.data.error.code,
        parsed.data.error.message,
      );
    }
  } catch {
    // Non-JSON error body
  }
  return new PredictionApiError(
    response.status,
    'REQUEST_FAILED',
    'Unable to complete the prediction request.',
  );
}

export async function fetchMatchPredictionContext(
  matchId: string,
  signal?: AbortSignal,
): Promise<MatchPredictionContext> {
  const init: RequestInit = { method: 'GET', cache: 'no-store' };
  if (signal) init.signal = signal;
  const response = await fetch(
    `${getApiBaseUrl()}/api/matches/${encodeURIComponent(matchId)}/predictions/results`,
    init,
  );
  if (!response.ok) throw await toApiError(response);
  return (await response.json()) as MatchPredictionContext;
}

export async function fetchMyPredictions(
  matchId: string,
  signal?: AbortSignal,
): Promise<MyPredictionsResponse | null> {
  const init: RequestInit = {
    method: 'GET',
    cache: 'no-store',
    credentials: 'include',
  };
  if (signal) init.signal = signal;
  const response = await fetch(
    `${getApiBaseUrl()}/api/matches/${encodeURIComponent(matchId)}/predictions/me`,
    init,
  );
  if (response.status === 401) {
    return null;
  }
  if (!response.ok) throw await toApiError(response);
  return (await response.json()) as MyPredictionsResponse;
}

export async function submitPredictionApi(
  matchId: string,
  payload: SubmitPredictionRequest,
): Promise<{
  readonly prediction: PredictionRecordResponse;
  readonly totalPredictions: number;
  readonly participantType?: 'user' | 'guest';
  readonly participantId?: string | null;
  readonly displayName?: string | null;
}> {
  const response = await fetch(
    `${getApiBaseUrl()}/api/matches/${encodeURIComponent(matchId)}/predictions`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload),
    },
  );
  if (!response.ok) throw await toApiError(response);
  const raw = (await response.json()) as {
    prediction: unknown;
    totalPredictions: number;
    participantType?: 'user' | 'guest';
    participantId?: string | null;
    displayName?: string | null;
  };
  return {
    prediction: predictionRecordResponseSchema.parse(raw.prediction),
    totalPredictions: raw.totalPredictions,
    ...(raw.participantType ? { participantType: raw.participantType } : {}),
    ...(raw.participantId !== undefined ? { participantId: raw.participantId } : {}),
    ...(raw.displayName !== undefined ? { displayName: raw.displayName } : {}),
  };
}

export async function claimGuestPredictionsApi(
  matchId: string,
): Promise<{ readonly claimedCount: number; readonly skippedConflictCount: number }> {
  const response = await fetch(
    `${getApiBaseUrl()}/api/matches/${encodeURIComponent(matchId)}/predictions/claim`,
    {
      method: 'POST',
      credentials: 'include',
    },
  );
  if (!response.ok) throw await toApiError(response);
  return (await response.json()) as {
    readonly claimedCount: number;
    readonly skippedConflictCount: number;
  };
}

export async function fetchLeaderboardApi(
  matchId: string,
  signal?: AbortSignal,
): Promise<LeaderboardResponse> {
  const init: RequestInit = { method: 'GET', cache: 'no-store' };
  if (signal) init.signal = signal;
  const response = await fetch(
    `${getApiBaseUrl()}/api/matches/${encodeURIComponent(matchId)}/leaderboard`,
    init,
  );
  if (!response.ok) throw await toApiError(response);
  const raw: unknown = await response.json();
  return leaderboardResponseSchema.parse(raw);
}
