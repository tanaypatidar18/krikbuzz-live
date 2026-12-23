import type {
  ExtraType,
  MatchCategory,
  MatchFormat,
  MatchStatus,
  WicketType,
} from '@krikbuzz/shared';
import { formatOvers } from '../simulator/simulator.engine.js';
import {
  computeFreshnessStatus,
  CricketProviderError,
  type CricketDataProvider,
  type CricketProviderCapabilities,
  type ProviderBatterLine,
  type ProviderBowlerLine,
  type ProviderCommentaryEntry,
  type ProviderDelivery,
  type ProviderInningsSummary,
  type ProviderMatchSummary,
  type ProviderPlayerProfile,
  type ProviderPlayerStatLine,
  type ProviderPlayingXIPlayer,
  type ProviderScorecardPayload,
  type ProviderSeriesDetails,
  type ProviderStandingRow,
} from './cricket-provider.types.js';

interface SportmonksTeam {
  id: number;
  name?: string;
  code?: string;
  image_path?: string | null;
}

interface SportmonksRun {
  id?: number;
  team_id?: number;
  inning?: number;
  score?: number;
  wickets?: number;
  overs?: number;
}

interface SportmonksBatting {
  id?: number;
  player_id?: number;
  team_id?: number;
  active?: boolean;
  scoreboard?: string;
  score?: number;
  ball?: number;
  four_x?: number;
  six_x?: number;
  rate?: number;
  fow_score?: number | null;
  fow_balls?: number | null;
  batsman?: { fullname?: string; firstname?: string; lastname?: string };
  result?: { name?: string; out?: boolean };
}

interface SportmonksBowling {
  id?: number;
  player_id?: number;
  team_id?: number;
  scoreboard?: string;
  overs?: number;
  medians?: number;
  runs?: number;
  wickets?: number;
  wide?: number;
  noball?: number;
  no_ball?: number;
  rate?: number;
  bowler?: { fullname?: string; firstname?: string; lastname?: string };
}

interface SportmonksLineupEntry {
  player_id?: number;
  team_id?: number;
  fullname?: string;
  captain?: boolean;
  wicketkeeper?: boolean;
  substitution?: boolean;
  lineup?: { captain?: boolean; wicketkeeper?: boolean; substitution?: boolean };
  position?: { name?: string };
}

interface SportmonksBall {
  id: number;
  fixture_id?: number;
  team_id?: number;
  ball?: number;
  o_number?: number;
  scoreboard?: string;
  score?:
    | number
    | {
        runs?: number;
        name?: string;
        is_wicket?: boolean;
        noball?: number;
        noball_runs?: number;
        bye?: number;
        leg_bye?: number;
      };
  batsman_id?: number;
  bowler_id?: number;
  batsman_one_id?: number | null;
  batsman_two_id?: number | null;
  batsman_out_id?: number | null;
  batsman?: { fullname?: string };
  bowler?: { fullname?: string };
  batsmanout?: { fullname?: string };
  bye?: number;
  leg_bye?: number;
  wide?: number;
  no_ball?: number;
  noball_runs?: number;
  is_wicket?: boolean;
  updated_at?: string;
}

interface SportmonksFixture {
  id: number;
  league_id?: number;
  season_id?: number;
  round?: string;
  localteam_id?: number;
  visitorteam_id?: number;
  localteam?: SportmonksTeam;
  visitorteam?: SportmonksTeam;
  league?: { id?: number; name?: string; code?: string; type?: string; image_path?: string | null };
  venue?: { name?: string; city?: string } | null;
  starting_at?: string | null;
  updated_at?: string | null;
  type?: string;
  status?: string;
  note?: string | null;
  toss_won_team_id?: number | null;
  elected?: string | null;
  runs?: SportmonksRun[];
  batting?: SportmonksBatting[];
  bowling?: SportmonksBowling[];
  lineup?: SportmonksLineupEntry[];
  balls?: SportmonksBall[];
}

interface SportmonksWrapper<T> {
  data?: T;
  message?: string;
}

function oversFloatToLegalBalls(overs: number | undefined): number {
  if (typeof overs !== 'number' || !Number.isFinite(overs) || overs <= 0) return 0;
  const whole = Math.floor(overs);
  const frac = Math.round((overs - whole) * 10);
  return whole * 6 + Math.min(5, Math.max(0, frac));
}

function normalizeFormat(raw: string | undefined): MatchFormat {
  const upper = (raw ?? '').toUpperCase();
  if (upper.includes('TEST') || upper.includes('4DAY')) return 'TEST';
  if (upper.includes('ODI') || upper.includes('LIST A') || upper.includes('50')) return 'ODI';
  return 'T20';
}

function normalizeCategory(
  leagueName: string | undefined,
  rawType: string | undefined,
): MatchCategory {
  const combined = `${leagueName ?? ''} ${rawType ?? ''}`.toLowerCase();
  if (
    combined.includes('international') ||
    combined.includes('t20i') ||
    combined.includes('odi') ||
    combined.includes('test') ||
    combined.includes('icc') ||
    combined.includes('world cup') ||
    combined.includes('asia cup')
  ) {
    return 'international';
  }
  return 'domestic';
}

function normalizeStatus(raw: string | undefined): MatchStatus {
  const s = (raw ?? '').toLowerCase();
  if (s === 'ns' || s.includes('scheduled') || s.includes('upcoming')) return 'scheduled';
  if (s.includes('finished') || s.includes('completed') || s.includes('result')) return 'completed';
  if (s.includes('aban') || s.includes('cancel') || s.includes('no result')) return 'abandoned';
  if (s.includes('innings break') || s.includes('break')) return 'innings_break';
  if (s.includes('interrupt') || s.includes('delay') || s.includes('stump') || s.includes('rain')) {
    return 'paused';
  }
  if (s.includes('inning') || s.includes('live')) return 'live';
  return 'scheduled';
}

function scoreboardToInningsNumber(sb: string | undefined): number {
  const match = /^S(\d+)$/i.exec(sb ?? '');
  if (match?.[1]) {
    const n = Number(match[1]);
    if (Number.isInteger(n) && n >= 1 && n <= 4) return n;
  }
  return 1;
}

function shortTeamName(name: string, code?: string): string {
  if (code && code.trim().length >= 2) return code.trim().toUpperCase().slice(0, 5);
  const words = name.trim().split(/\s+/);
  if (words.length >= 2) {
    return `${words[0]?.[0] ?? ''}${words[1]?.[0] ?? ''}`.toUpperCase();
  }
  return name.slice(0, 3).toUpperCase();
}

function normalizeWicketType(scoreName: string | undefined): WicketType | null {
  const n = (scoreName ?? '').toLowerCase();
  if (n.includes('lbw')) return 'lbw';
  if (n.includes('run out') || n.includes('runout')) return 'run_out';
  if (n.includes('stump')) return 'stumped';
  if (n.includes('hit wicket')) return 'hit_wicket';
  if (n.includes('retired hurt')) return 'retired_hurt';
  if (n.includes('obstruct')) return 'obstructing_field';
  if (n.includes('caught') || n.includes('catch')) return 'caught';
  if (n.includes('bowled') || n.includes('wicket')) return 'bowled';
  return null;
}

export interface SportmonksProviderOptions {
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

/**
 * Official Sportmonks Cricket API v2.0 adapter.
 * Docs: https://docs.sportmonks.com/cricket
 *
 * - Keeps `api_token` strictly server-side (never returned or logged).
 * - Uses official documented endpoints & includes (`runs,batting,bowling,lineup,balls,localteam,visitorteam,league,venue`).
 * - Never invents missing fields or falls back to fake/demo cricket data.
 */
export class SportmonksCricketProvider implements CricketDataProvider {
  public readonly name = 'sportmonks';
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: SportmonksProviderOptions) {
    this.baseUrl = (options.baseUrl ?? 'https://cricket.sportmonks.com/api/v2.0').replace(
      /\/$/,
      '',
    );
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  getCapabilities(): CricketProviderCapabilities {
    return {
      configured: true,
      provider: this.name,
      supportsBallByBall: true,
      supportsCommentary: false,
      supportsPlayingXI: true,
      supportsStandings: true,
      message:
        'Connected to Sportmonks Cricket API v2.0 (ball-by-ball, scorecards, lineups, standings). Rich prose commentary is generated asynchronously by Gemini AI when GEMINI_API_KEY is configured.',
    };
  }

  private async requestJson<T>(
    endpointPath: string,
    params: Record<string, string> = {},
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}${endpointPath}`);
    url.searchParams.set('api_token', this.options.apiKey);
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, v);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new CricketProviderError(
        503,
        'PROVIDER_UNAVAILABLE',
        error instanceof Error && error.name === 'TimeoutError'
          ? 'Cricket data provider request timed out.'
          : 'Unable to reach cricket data provider.',
        true,
      );
    }

    if (response.status === 401 || response.status === 403) {
      throw new CricketProviderError(
        503,
        'PROVIDER_AUTH_FAILED',
        'Cricket data provider rejected API credentials or plan does not cover this resource.',
        false,
      );
    }
    if (response.status === 404) {
      throw new CricketProviderError(
        404,
        'MATCH_NOT_FOUND',
        'Requested cricket resource not found.',
      );
    }
    if (response.status === 429) {
      throw new CricketProviderError(
        429,
        'PROVIDER_RATE_LIMITED',
        'Cricket data provider rate limit reached. Retrying shortly.',
        true,
      );
    }
    if (!response.ok) {
      throw new CricketProviderError(
        503,
        'PROVIDER_ERROR',
        `Cricket data provider returned HTTP ${response.status}.`,
        response.status >= 500,
      );
    }

    const wrapper = (await response.json()) as SportmonksWrapper<T>;
    if (!wrapper || wrapper.data === undefined) {
      throw new CricketProviderError(
        502,
        'PROVIDER_MALFORMED_RESPONSE',
        'Cricket data provider returned an unexpected payload.',
        true,
      );
    }
    return wrapper.data;
  }

  private normalizeFixture(fx: SportmonksFixture): ProviderMatchSummary {
    const homeName = fx.localteam?.name ?? `Team ${fx.localteam_id ?? 'Home'}`;
    const awayName = fx.visitorteam?.name ?? `Team ${fx.visitorteam_id ?? 'Away'}`;
    const status = normalizeStatus(fx.status);
    const teamNameById = new Map<number, string>();
    if (fx.localteam_id) teamNameById.set(fx.localteam_id, homeName);
    if (fx.visitorteam_id) teamNameById.set(fx.visitorteam_id, awayName);

    const innings: ProviderInningsSummary[] = (fx.runs ?? [])
      .map((r) => {
        const legalBalls = oversFloatToLegalBalls(r.overs);
        const teamId = String(r.team_id ?? 0);
        return {
          inningsNumber: r.inning ?? 1,
          teamId,
          teamName: (r.team_id ? teamNameById.get(r.team_id) : undefined) ?? `Team ${teamId}`,
          runs: r.score ?? 0,
          wickets: r.wickets ?? 0,
          legalBalls,
          overs: formatOvers(legalBalls),
          extras: 0,
        };
      })
      .sort((a, b) => a.inningsNumber - b.inningsNumber);

    const currentInnings =
      innings.length > 0 ? (innings[innings.length - 1]?.inningsNumber ?? 1) : 1;
    const firstInn = innings.find((i) => i.inningsNumber === 1);
    const targetRuns = innings.length >= 2 && firstInn ? firstInn.runs + 1 : null;

    let tossSummary: string | null = null;
    if (fx.toss_won_team_id && fx.elected) {
      const winner = teamNameById.get(fx.toss_won_team_id);
      if (winner) {
        tossSummary = `${winner} won toss & elected to ${fx.elected}`;
      }
    }

    const updatedAt = fx.updated_at ? new Date(fx.updated_at) : null;
    const syncedAt = new Date();
    const venueParts = [fx.venue?.name, fx.venue?.city].filter((p): p is string => Boolean(p));

    return {
      provider: this.name,
      providerMatchId: String(fx.id),
      name: `${homeName} vs ${awayName}${fx.round ? ` · ${fx.round}` : ''}`,
      status,
      statusText: fx.note ?? fx.status ?? status,
      format: normalizeFormat(fx.type),
      category: normalizeCategory(fx.league?.name, fx.league?.type),
      seriesId: fx.season_id ? String(fx.season_id) : fx.league_id ? String(fx.league_id) : null,
      seriesName: fx.league?.name ?? null,
      venue: venueParts.length > 0 ? venueParts.join(', ') : null,
      tossSummary,
      homeTeam: {
        id: String(fx.localteam_id ?? 'home'),
        name: homeName,
        shortName: shortTeamName(homeName, fx.localteam?.code),
        logoUrl: fx.localteam?.image_path ?? null,
      },
      awayTeam: {
        id: String(fx.visitorteam_id ?? 'away'),
        name: awayName,
        shortName: shortTeamName(awayName, fx.visitorteam?.code),
        logoUrl: fx.visitorteam?.image_path ?? null,
      },
      innings,
      currentInnings,
      targetRuns,
      resultSummary: status === 'completed' || status === 'abandoned' ? (fx.note ?? null) : null,
      startingAt: fx.starting_at ?? null,
      providerUpdatedAt: fx.updated_at ?? null,
      freshnessStatus: computeFreshnessStatus({
        matchStatus: status,
        providerUpdatedAt: updatedAt,
        lastSyncedAt: syncedAt,
      }),
      hasBallByBall: Array.isArray(fx.balls) && fx.balls.length > 0,
    };
  }

  private normalizeBalls(fx: SportmonksFixture): ProviderDelivery[] {
    const rawBalls = fx.balls ?? [];
    const nameByPlayerId = new Map<number, string>();
    for (const p of fx.lineup ?? []) {
      if (p.player_id && p.fullname) nameByPlayerId.set(p.player_id, p.fullname);
    }

    return [...rawBalls]
      .sort((a, b) => a.id - b.id)
      .map((b) => {
        const scoreObj = typeof b.score === 'object' && b.score !== null ? b.score : null;
        const totalBallRuns = typeof b.score === 'number' ? b.score : (scoreObj?.runs ?? 0);
        const wide = b.wide ?? 0;
        const noBall = b.no_ball ?? scoreObj?.noball ?? 0;
        const bye = b.bye ?? scoreObj?.bye ?? 0;
        const legBye = b.leg_bye ?? scoreObj?.leg_bye ?? 0;

        let extraType: ExtraType = 'none';
        let extraRuns = 0;
        let isLegal = true;
        if (wide > 0) {
          extraType = 'wide';
          extraRuns = wide;
          isLegal = false;
        } else if (noBall > 0) {
          extraType = 'no_ball';
          extraRuns = b.noball_runs ?? scoreObj?.noball_runs ?? noBall;
          isLegal = false;
        } else if (bye > 0) {
          extraType = 'bye';
          extraRuns = bye;
        } else if (legBye > 0) {
          extraType = 'leg_bye';
          extraRuns = legBye;
        }

        const isWicket = Boolean(b.is_wicket ?? scoreObj?.is_wicket ?? b.batsman_out_id);
        const wicketType = isWicket ? normalizeWicketType(scoreObj?.name) : null;
        const batterName =
          b.batsman?.fullname ??
          (b.batsman_id ? nameByPlayerId.get(b.batsman_id) : undefined) ??
          'Unknown Batter';
        const bowlerName =
          b.bowler?.fullname ??
          (b.bowler_id ? nameByPlayerId.get(b.bowler_id) : undefined) ??
          'Unknown Bowler';
        const dismissedName =
          b.batsmanout?.fullname ??
          (b.batsman_out_id ? nameByPlayerId.get(b.batsman_out_id) : undefined) ??
          null;

        const overNumber =
          typeof b.o_number === 'number'
            ? b.o_number
            : typeof b.ball === 'number'
              ? Math.floor(b.ball)
              : 0;
        const ballNumber =
          typeof b.ball === 'number'
            ? Math.max(1, Math.round((b.ball - Math.floor(b.ball)) * 10) || Math.trunc(b.ball))
            : 1;

        const runsBat = Math.max(
          0,
          totalBallRuns -
            (extraType === 'bye' || extraType === 'leg_bye' || extraType === 'wide'
              ? extraRuns
              : 0),
        );

        return {
          sourceEventId: String(b.id),
          providerMatchId: String(fx.id),
          inningsNumber: scoreboardToInningsNumber(b.scoreboard),
          overNumber,
          ballNumber,
          runsBat,
          extras: extraRuns,
          totalRuns: totalBallRuns + (typeof b.score === 'object' ? 0 : wide + noBall),
          extraType,
          isLegal,
          isWicket,
          wicketType,
          batter: batterName,
          nonStriker: b.batsman_two_id ? (nameByPlayerId.get(b.batsman_two_id) ?? null) : null,
          dismissedBatter: isWicket ? (dismissedName ?? batterName) : null,
          bowler: bowlerName,
          commentaryText: scoreObj?.name ?? null,
          sourceTimestamp: b.updated_at ?? null,
        };
      });
  }

  async getLiveMatches(): Promise<ProviderMatchSummary[]> {
    const data = await this.requestJson<SportmonksFixture[]>('/livescores', {
      include: 'localteam,visitorteam,league,venue,runs',
    });
    return (Array.isArray(data) ? data : []).map((fx) => this.normalizeFixture(fx));
  }

  async getUpcomingMatches(): Promise<ProviderMatchSummary[]> {
    const now = new Date();
    const weekLater = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const data = await this.requestJson<SportmonksFixture[]>('/fixtures', {
      include: 'localteam,visitorteam,league,venue,runs',
      'filter[starts_between]': `${now.toISOString()},${weekLater.toISOString()}`,
      sort: 'starting_at',
    });
    return (Array.isArray(data) ? data : [])
      .map((fx) => this.normalizeFixture(fx))
      .filter((m) => m.status === 'scheduled');
  }

  async getRecentMatches(): Promise<ProviderMatchSummary[]> {
    const now = new Date();
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const data = await this.requestJson<SportmonksFixture[]>('/fixtures', {
      include: 'localteam,visitorteam,league,venue,runs',
      'filter[starts_between]': `${weekAgo.toISOString()},${now.toISOString()}`,
      sort: '-starting_at',
    });
    return (Array.isArray(data) ? data : [])
      .map((fx) => this.normalizeFixture(fx))
      .filter((m) => m.status === 'completed' || m.status === 'abandoned');
  }

  private async fetchFullFixture(providerMatchId: string): Promise<SportmonksFixture> {
    return this.requestJson<SportmonksFixture>(`/fixtures/${encodeURIComponent(providerMatchId)}`, {
      include:
        'localteam,visitorteam,league,venue,runs,batting.batsman,bowling.bowler,lineup,balls',
    });
  }

  async getMatchDetails(providerMatchId: string): Promise<ProviderMatchSummary> {
    const fx = await this.fetchFullFixture(providerMatchId);
    return this.normalizeFixture(fx);
  }

  async getScorecard(providerMatchId: string): Promise<ProviderScorecardPayload> {
    const fx = await this.fetchFullFixture(providerMatchId);
    const match = this.normalizeFixture(fx);
    const teamNameById = new Map<number, string>();
    if (fx.localteam_id && fx.localteam?.name) teamNameById.set(fx.localteam_id, fx.localteam.name);
    if (fx.visitorteam_id && fx.visitorteam?.name) {
      teamNameById.set(fx.visitorteam_id, fx.visitorteam.name);
    }

    const batting: ProviderBatterLine[] = (fx.batting ?? []).map((b) => ({
      playerId: String(b.player_id ?? 0),
      name: b.batsman?.fullname ?? `Player ${b.player_id ?? ''}`.trim(),
      inningsNumber: scoreboardToInningsNumber(b.scoreboard),
      teamName: (b.team_id ? teamNameById.get(b.team_id) : undefined) ?? '',
      runs: b.score ?? 0,
      balls: b.ball ?? 0,
      fours: b.four_x ?? 0,
      sixes: b.six_x ?? 0,
      strikeRate: b.rate ?? 0,
      isNotOut: b.result?.out === false || Boolean(b.active),
      isOnStrike: Boolean(b.active),
      dismissal: b.result?.name ?? null,
      fallOfWicketScore: b.fow_score ?? null,
      fallOfWicketOver: typeof b.fow_balls === 'number' ? String(b.fow_balls) : null,
    }));

    const bowling: ProviderBowlerLine[] = (fx.bowling ?? []).map((bw) => {
      const legalBalls = oversFloatToLegalBalls(bw.overs);
      return {
        playerId: String(bw.player_id ?? 0),
        name: bw.bowler?.fullname ?? `Player ${bw.player_id ?? ''}`.trim(),
        inningsNumber: scoreboardToInningsNumber(bw.scoreboard),
        teamName: (bw.team_id ? teamNameById.get(bw.team_id) : undefined) ?? '',
        overs: formatOvers(legalBalls),
        legalBalls,
        maidens: bw.medians ?? 0,
        runsConceded: bw.runs ?? 0,
        wickets: bw.wickets ?? 0,
        wides: bw.wide ?? 0,
        noBalls: bw.no_ball ?? bw.noball ?? 0,
        economy: bw.rate ?? 0,
      };
    });

    const fallOfWickets = batting
      .filter((b) => b.fallOfWicketScore !== null && b.fallOfWicketOver !== null)
      .sort(
        (a, b) =>
          a.inningsNumber - b.inningsNumber ||
          (a.fallOfWicketScore ?? 0) - (b.fallOfWicketScore ?? 0),
      )
      .map((b, idx) => ({
        inningsNumber: b.inningsNumber,
        wicketNumber: idx + 1,
        score: b.fallOfWicketScore ?? 0,
        over: b.fallOfWicketOver ?? '0.0',
        batter: b.name,
      }));

    return { match, batting, bowling, fallOfWickets };
  }

  async getBallByBall(providerMatchId: string): Promise<ProviderDelivery[]> {
    const fx = await this.fetchFullFixture(providerMatchId);
    return this.normalizeBalls(fx);
  }

  async getCommentary(providerMatchId: string): Promise<ProviderCommentaryEntry[]> {
    const balls = await this.getBallByBall(providerMatchId);
    return balls
      .filter((b) => Boolean(b.commentaryText))
      .map((b) => ({
        sourceEventId: b.sourceEventId,
        inningsNumber: b.inningsNumber,
        overNumber: b.overNumber,
        ballNumber: b.ballNumber,
        text: b.commentaryText ?? '',
        isWicket: b.isWicket,
        sourceTimestamp: b.sourceTimestamp,
      }));
  }

  async getPlayingXI(providerMatchId: string): Promise<ProviderPlayingXIPlayer[]> {
    const fx = await this.fetchFullFixture(providerMatchId);
    const teamNameById = new Map<number, string>();
    if (fx.localteam_id && fx.localteam?.name) teamNameById.set(fx.localteam_id, fx.localteam.name);
    if (fx.visitorteam_id && fx.visitorteam?.name) {
      teamNameById.set(fx.visitorteam_id, fx.visitorteam.name);
    }

    return (fx.lineup ?? []).map((p) => ({
      playerId: String(p.player_id ?? 0),
      name: p.fullname ?? `Player ${p.player_id ?? ''}`.trim(),
      teamId: String(p.team_id ?? 0),
      teamName: (p.team_id ? teamNameById.get(p.team_id) : undefined) ?? '',
      role: p.position?.name ?? null,
      isCaptain: Boolean(p.captain ?? p.lineup?.captain),
      isWicketkeeper: Boolean(p.wicketkeeper ?? p.lineup?.wicketkeeper),
      isSubstitute: Boolean(p.substitution ?? p.lineup?.substitution),
    }));
  }

  async getPlayerProfile(providerPlayerId: string): Promise<ProviderPlayerProfile> {
    const raw = await this.requestJson<{
      id: number;
      fullname?: string;
      firstname?: string;
      lastname?: string;
      country?: { name?: string };
      image_path?: string | null;
      position?: { name?: string };
      battingstyle?: string | null;
      bowlingstyle?: string | null;
      dateofbirth?: string | null;
    }>(`/players/${encodeURIComponent(providerPlayerId)}`, {
      include: 'country',
    });
    const name = raw.fullname ?? [raw.firstname, raw.lastname].filter(Boolean).join(' ');
    return {
      providerPlayerId: String(raw.id),
      name: name || `Player ${raw.id}`,
      fullName: name || `Player ${raw.id}`,
      country: raw.country?.name ?? null,
      imageUrl: raw.image_path ?? null,
      role: raw.position?.name ?? null,
      battingStyle: raw.battingstyle ?? null,
      bowlingStyle: raw.bowlingstyle ?? null,
      dateOfBirth: raw.dateofbirth ?? null,
    };
  }

  async getPlayerStats(providerPlayerId: string): Promise<ProviderPlayerStatLine[]> {
    const raw = await this.requestJson<{
      career?: {
        type?: string;
        batting?: {
          matches?: number;
          innings?: number;
          runs_scored?: number;
          average?: number;
          strike_rate?: number;
        };
        bowling?: {
          matches?: number;
          innings?: number;
          wickets?: number;
          average?: number;
          econ_rate?: number;
        };
      }[];
    }>(`/players/${encodeURIComponent(providerPlayerId)}`, {
      include: 'career',
    });

    return (raw.career ?? []).map((c) => ({
      format: c.type ?? 'Unknown',
      matches: c.batting?.matches ?? c.bowling?.matches ?? 0,
      innings: c.batting?.innings ?? c.bowling?.innings ?? 0,
      runs: c.batting?.runs_scored ?? 0,
      battingAverage: c.batting?.average ?? null,
      strikeRate: c.batting?.strike_rate ?? null,
      wickets: c.bowling?.wickets ?? 0,
      bowlingAverage: c.bowling?.average ?? null,
      economy: c.bowling?.econ_rate ?? null,
    }));
  }

  async getSeriesDetails(providerSeriesId: string): Promise<ProviderSeriesDetails> {
    const raw = await this.requestJson<{
      id: number;
      name?: string;
      type?: string;
      image_path?: string | null;
      season_id?: number;
    }>(`/leagues/${encodeURIComponent(providerSeriesId)}`);
    return {
      providerSeriesId: String(raw.id),
      name: raw.name ?? `Series ${raw.id}`,
      category: normalizeCategory(raw.name, raw.type),
      seasonId: raw.season_id ? String(raw.season_id) : null,
      seasonName: null,
      logoUrl: raw.image_path ?? null,
    };
  }

  async getSeriesStandings(providerSeriesId: string): Promise<ProviderStandingRow[]> {
    const rows = await this.requestJson<
      {
        position?: number;
        team_id?: number;
        team?: { name?: string };
        played?: number;
        won?: number;
        lost?: number;
        draw?: number;
        noresult?: number;
        points?: number;
        netto_run_rate?: number | null;
      }[]
    >(`/standings/season/${encodeURIComponent(providerSeriesId)}`, {
      include: 'team',
    });

    return (Array.isArray(rows) ? rows : []).map((r, idx) => ({
      position: r.position ?? idx + 1,
      teamId: String(r.team_id ?? 0),
      teamName: r.team?.name ?? `Team ${r.team_id ?? ''}`.trim(),
      played: r.played ?? 0,
      won: r.won ?? 0,
      lost: r.lost ?? 0,
      draw: r.draw ?? 0,
      noResult: r.noresult ?? 0,
      points: r.points ?? 0,
      netRunRate: r.netto_run_rate ?? null,
    }));
  }
}
