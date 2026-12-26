import { ballBroadcastEventSchema, type BallBroadcastEvent } from '@krikbuzz/shared';
import { getPublicEnv } from '@/lib/env';

export interface ApiBatterStats {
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

export interface ApiBowlerStats {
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

export interface ApiBallRecord {
  readonly id: string;
  readonly matchId: string;
  readonly inningsId: string;
  readonly seq: number;
  readonly overNumber: number;
  readonly ballNumber: number;
  readonly runsBat: number;
  readonly extras: number;
  readonly extraType: 'none' | 'wide' | 'no_ball' | 'bye' | 'leg_bye';
  readonly totalRuns: number;
  readonly isLegal: boolean;
  readonly isWicket: boolean;
  readonly wicketType: string | null;
  readonly batter: string;
  readonly nonStriker: string | null;
  readonly dismissedBatter: string | null;
  readonly bowler: string;
  readonly createdAt: string;
}

export interface ApiInningsScoreboard {
  readonly id: string;
  readonly inningsNumber: number;
  readonly battingTeam: string;
  readonly bowlingTeam: string;
  readonly status: 'not_started' | 'in_progress' | 'completed';
  readonly runs: number;
  readonly wickets: number;
  readonly legalBalls: number;
  readonly overs: string;
  readonly extras: number;
  readonly runRate: number;
  readonly striker: string;
  readonly nonStriker: string;
  readonly currentBowler: string;
  readonly batters: readonly ApiBatterStats[];
  readonly bowlers: readonly ApiBowlerStats[];
}

export interface ApiMatchScoreboard {
  readonly id: string;
  readonly slug: string | null;
  readonly name: string;
  readonly status: 'scheduled' | 'live' | 'innings_break' | 'paused' | 'completed' | 'abandoned';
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
  readonly innings: readonly ApiInningsScoreboard[];
  readonly currentScore: {
    readonly battingTeam: string;
    readonly runs: number;
    readonly wickets: number;
    readonly legalBalls: number;
    readonly overs: string;
    readonly runRate: number;
    readonly currentBatters: readonly ApiBatterStats[];
    readonly currentBowler: ApiBowlerStats | null;
  } | null;
  readonly recentDeliveries: readonly ApiBallRecord[];
}

export function getApiBaseUrl(): string {
  return getPublicEnv().NEXT_PUBLIC_API_BASE_URL.replace(/\/+$/, '');
}

export function getWebSocketBaseUrl(): string {
  return getPublicEnv().NEXT_PUBLIC_WS_URL.replace(/\/+$/, '');
}

export async function checkApiHealth(signal?: AbortSignal): Promise<boolean> {
  try {
    const init: RequestInit = { method: 'GET', cache: 'no-store' };
    if (signal) init.signal = signal;
    const response = await fetch(`${getApiBaseUrl()}/api/health`, init);
    return response.ok;
  } catch {
    return false;
  }
}

export async function fetchMatchesList(signal?: AbortSignal): Promise<ApiMatchScoreboard[]> {
  const init: RequestInit = { method: 'GET', cache: 'no-store' };
  if (signal) init.signal = signal;
  const response = await fetch(`${getApiBaseUrl()}/api/matches`, init);

  if (!response.ok) {
    throw new Error(`Unable to fetch matches (${response.status}).`);
  }

  const data = (await response.json()) as { matches?: ApiMatchScoreboard[] };
  return Array.isArray(data.matches) ? data.matches : [];
}

export async function fetchMatchScoreboard(
  matchId: string,
  signal?: AbortSignal,
): Promise<ApiMatchScoreboard> {
  const init: RequestInit = { method: 'GET', cache: 'no-store' };
  if (signal) init.signal = signal;
  const response = await fetch(
    `${getApiBaseUrl()}/api/matches/${encodeURIComponent(matchId)}`,
    init,
  );

  if (!response.ok) {
    throw new Error(`Unable to fetch match scoreboard (${response.status}).`);
  }

  const data = (await response.json()) as { match: ApiMatchScoreboard };
  return data.match;
}

/**
 * HTTP reconciliation endpoint matching the required assignment contract:
 * GET /api/matches/:id/balls?since=<seq> -> { balls: [...] }
 */
export async function fetchBallsSince(
  matchId: string,
  sinceSeq: number,
  signal?: AbortSignal,
): Promise<ApiBallRecord[]> {
  const safeSince = Number.isSafeInteger(sinceSeq) && sinceSeq >= 0 ? sinceSeq : 0;
  const init: RequestInit = { method: 'GET', cache: 'no-store' };
  if (signal) init.signal = signal;
  const response = await fetch(
    `${getApiBaseUrl()}/api/matches/${encodeURIComponent(matchId)}/balls?since=${safeSince}`,
    init,
  );

  if (!response.ok) {
    throw new Error(`Unable to reconcile missed balls (${response.status}).`);
  }

  const data = (await response.json()) as { balls?: ApiBallRecord[] };
  return Array.isArray(data.balls) ? data.balls : [];
}

export function parseBallBroadcastEvent(raw: string): BallBroadcastEvent | null {
  try {
    const parsed = ballBroadcastEventSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function calculateReconnectDelayMs(attempt: number): number {
  const baseMs = 1000;
  const maxMs = 10_000;
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
  const jitter = exp * 0.15 * Math.random();
  return Math.round(Math.min(maxMs, exp + jitter));
}

/**
 * Reconciles local sequence tracking against an authoritative scoreboard snapshot.
 * If the server legitimately reset/looped the match to a lower sequence (e.g. demo
 * cycle rollover from seq 180 -> 12), resets local tracking so new-cycle deliveries
 * are not silently discarded as duplicates.
 */
export function resolveNextSequenceFromScoreboard(
  currentSeq: number,
  freshLastSeq: number,
): { readonly nextSeq: number; readonly didReset: boolean } {
  if (freshLastSeq < currentSeq) {
    return { nextSeq: Math.max(0, freshLastSeq), didReset: true };
  }
  return { nextSeq: Math.max(currentSeq, freshLastSeq), didReset: false };
}

export function formatOversFromLegalBalls(legalBalls: number): string {
  const completed = Math.floor(legalBalls / 6);
  const rem = legalBalls % 6;
  return `${completed}.${rem}`;
}

export function ballRecordFromBroadcast(event: BallBroadcastEvent): ApiBallRecord {
  const extraType = event.extras.type ?? 'none';
  const extraRuns = event.extras.runs ?? 0;
  return {
    id: `${event.matchId}-${event.seq}`,
    matchId: event.matchId,
    inningsId: `${event.matchId}-inn-${event.innings}`,
    seq: event.seq,
    overNumber: event.over,
    ballNumber: event.ball,
    runsBat: event.runsBat ?? Math.max(0, event.runs - extraRuns),
    extras: extraRuns,
    extraType,
    totalRuns: event.runs,
    isLegal: event.isLegal ?? (extraType !== 'wide' && extraType !== 'no_ball'),
    isWicket: event.wicket,
    wicketType: event.wicketType ?? null,
    batter: event.batter ?? 'Batter',
    nonStriker: event.nonStriker ?? null,
    dismissedBatter: event.dismissedBatter ?? null,
    bowler: event.bowler ?? 'Bowler',
    createdAt: event.timestamp,
  };
}
