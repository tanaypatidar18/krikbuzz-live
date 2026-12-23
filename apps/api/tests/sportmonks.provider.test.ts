import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAppBundle } from '../src/app.js';
import { getEnv } from '../src/config/env.js';
import {
  computeFreshnessStatus,
  CricketProviderError,
  isConfiguredCricketApiKey,
} from '../src/providers/cricket-provider.types.js';
import { SportmonksCricketProvider } from '../src/providers/sportmonks.provider.js';
import { UnconfiguredCricketProvider } from '../src/providers/unconfigured.provider.js';
import { SimulatorService } from '../src/simulator/simulator.service.js';
import {
  InMemorySimulatorLock,
  InMemorySimulatorRepository,
} from './helpers/in-memory-simulator.js';

const MOCK_FIXTURE = {
  id: 98765,
  league_id: 1,
  season_id: 2026,
  round: '1st T20I',
  localteam_id: 10,
  visitorteam_id: 20,
  localteam: { id: 10, name: 'India', code: 'IND', image_path: 'https://cdn.example.com/ind.png' },
  visitorteam: {
    id: 20,
    name: 'Australia',
    code: 'AUS',
    image_path: 'https://cdn.example.com/aus.png',
  },
  league: { id: 1, name: 'International T20I Series', type: 'league' },
  venue: { name: 'Wankhede Stadium', city: 'Mumbai' },
  starting_at: '2026-12-23T14:00:00.000Z',
  updated_at: new Date().toISOString(),
  type: 'T20I',
  status: '1st Innings',
  note: 'India opted to bat',
  toss_won_team_id: 10,
  elected: 'batting',
  runs: [{ id: 1, team_id: 10, inning: 1, score: 48, wickets: 1, overs: 5.2 }],
  batting: [
    {
      id: 11,
      player_id: 101,
      team_id: 10,
      active: true,
      scoreboard: 'S1',
      score: 30,
      ball: 18,
      four_x: 4,
      six_x: 1,
      rate: 166.67,
      batsman: { fullname: 'Real Batter One' },
      result: { name: 'Not Out', out: false },
    },
  ],
  bowling: [
    {
      id: 21,
      player_id: 201,
      team_id: 20,
      scoreboard: 'S1',
      overs: 2.2,
      medians: 0,
      runs: 19,
      wickets: 1,
      wide: 1,
      no_ball: 0,
      rate: 8.14,
      bowler: { fullname: 'Real Bowler One' },
    },
  ],
  lineup: [
    {
      player_id: 101,
      team_id: 10,
      fullname: 'Real Batter One',
      captain: true,
      wicketkeeper: false,
      substitution: false,
      position: { name: 'Batsman' },
    },
    {
      player_id: 201,
      team_id: 20,
      fullname: 'Real Bowler One',
      captain: false,
      wicketkeeper: false,
      substitution: false,
      position: { name: 'Bowler' },
    },
  ],
  balls: [
    {
      id: 5001,
      fixture_id: 98765,
      team_id: 10,
      o_number: 5,
      ball: 5.1,
      scoreboard: 'S1',
      score: { runs: 4, name: 'Four Runs', is_wicket: false },
      batsman_id: 101,
      bowler_id: 201,
      wide: 0,
      no_ball: 0,
      bye: 0,
      leg_bye: 0,
      updated_at: '2026-12-23T14:25:00.000Z',
    },
    {
      id: 5002,
      fixture_id: 98765,
      team_id: 10,
      o_number: 5,
      ball: 5.2,
      scoreboard: 'S1',
      score: { runs: 0, name: 'Wicket Caught', is_wicket: true },
      batsman_id: 101,
      bowler_id: 201,
      batsman_out_id: 101,
      wide: 0,
      no_ball: 0,
      bye: 0,
      leg_bye: 0,
      updated_at: '2026-12-23T14:26:00.000Z',
    },
  ],
};

function mockFetch(payload: unknown, status = 200): typeof fetch {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  })) as unknown as typeof fetch;
}

describe('Real Cricket Provider Architecture & Isolation', () => {
  it('identifies configured vs placeholder cricket API keys accurately', () => {
    expect(isConfiguredCricketApiKey(undefined)).toBe(false);
    expect(isConfiguredCricketApiKey('')).toBe(false);
    expect(isConfiguredCricketApiKey('change_me_cricket_api_key')).toBe(false);
    expect(isConfiguredCricketApiKey('placeholder_key')).toBe(false);
    expect(isConfiguredCricketApiKey('sm_live_real_token_12345')).toBe(true);
  });

  it('returns honest empty arrays and 503 PROVIDER_NOT_CONFIGURED with zero fake fallback', async () => {
    const provider = new UnconfiguredCricketProvider();
    expect(provider.getCapabilities().configured).toBe(false);
    expect(await provider.getLiveMatches()).toEqual([]);
    expect(await provider.getUpcomingMatches()).toEqual([]);
    expect(await provider.getRecentMatches()).toEqual([]);
    await expect(provider.getScorecard('98765')).rejects.toMatchObject({
      statusCode: 503,
      code: 'PROVIDER_NOT_CONFIGURED',
    });
  });

  it('normalizes Sportmonks live matches, scorecard, playing XI, and ball-by-ball accurately', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/livescores')) {
        return { ok: true, status: 200, json: async () => ({ data: [MOCK_FIXTURE] }) };
      }
      if (url.includes('/fixtures/98765')) {
        return { ok: true, status: 200, json: async () => ({ data: MOCK_FIXTURE }) };
      }
      if (url.includes('/players/101')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              id: 101,
              fullname: 'Real Batter One',
              country: { name: 'India' },
              position: { name: 'Batsman' },
              career: [{ type: 'T20I', batting: { matches: 50, runs_scored: 1600, average: 40 } }],
            },
          }),
        };
      }
      if (url.includes('/standings/season/2026')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              { position: 1, team_id: 10, team: { name: 'India' }, played: 2, won: 2, points: 4 },
            ],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }) as unknown as typeof fetch;

    const provider = new SportmonksCricketProvider({
      apiKey: 'test-token-never-logged',
      fetchImpl,
    });

    const live = await provider.getLiveMatches();
    expect(live).toHaveLength(1);
    expect(live[0]?.homeTeam.name).toBe('India');
    expect(live[0]?.awayTeam.name).toBe('Australia');
    expect(live[0]?.category).toBe('international');
    expect(live[0]?.innings[0]?.runs).toBe(48);
    expect(live[0]?.innings[0]?.overs).toBe('5.2');
    expect(live[0]?.hasBallByBall).toBe(true);

    const sc = await provider.getScorecard('98765');
    expect(sc.batting[0]?.runs).toBe(30);
    expect(sc.bowling[0]?.wickets).toBe(1);
    expect(sc.bowling[0]?.overs).toBe('2.2');

    const balls = await provider.getBallByBall('98765');
    expect(balls).toHaveLength(2);
    expect(balls[0]?.sourceEventId).toBe('5001');
    expect(balls[0]?.totalRuns).toBe(4);
    expect(balls[1]?.isWicket).toBe(true);
    expect(balls[1]?.wicketType).toBe('caught');
    expect(balls[1]?.dismissedBatter).toBe('Real Batter One');

    const xi = await provider.getPlayingXI('98765');
    expect(xi).toHaveLength(2);
    expect(xi[0]?.isCaptain).toBe(true);

    const profile = await provider.getPlayerProfile('101');
    expect(profile.country).toBe('India');

    const stats = await provider.getPlayerStats('101');
    expect(stats[0]?.runs).toBe(1600);

    const standings = await provider.getSeriesStandings('2026');
    expect(standings[0]?.points).toBe(4);
  });

  it('maps provider auth, rate-limit, and outage errors cleanly without falling back to mock data', async () => {
    const authFail = new SportmonksCricketProvider({
      apiKey: 'bad-token',
      fetchImpl: mockFetch({}, 401),
    });
    await expect(authFail.getLiveMatches()).rejects.toBeInstanceOf(CricketProviderError);
    await expect(authFail.getLiveMatches()).rejects.toMatchObject({
      code: 'PROVIDER_AUTH_FAILED',
      statusCode: 503,
    });

    const rateLimited = new SportmonksCricketProvider({
      apiKey: 'ok-token',
      fetchImpl: mockFetch({}, 429),
    });
    await expect(rateLimited.getLiveMatches()).rejects.toMatchObject({
      code: 'PROVIDER_RATE_LIMITED',
      statusCode: 429,
      retryable: true,
    });
  });

  it('computes honest freshness states based on sync/update timestamps', () => {
    const now = new Date('2026-12-23T12:00:00.000Z');
    expect(
      computeFreshnessStatus({
        matchStatus: 'completed',
        providerUpdatedAt: null,
        lastSyncedAt: null,
        now,
      }),
    ).toBe('completed');
    expect(
      computeFreshnessStatus({
        matchStatus: 'live',
        providerUpdatedAt: null,
        lastSyncedAt: new Date(now.getTime() - 20_000),
        now,
      }),
    ).toBe('live');
    expect(
      computeFreshnessStatus({
        matchStatus: 'live',
        providerUpdatedAt: null,
        lastSyncedAt: new Date(now.getTime() - 120_000),
        now,
      }),
    ).toBe('delayed');
    expect(
      computeFreshnessStatus({
        matchStatus: 'live',
        providerUpdatedAt: null,
        lastSyncedAt: new Date(now.getTime() - 300_000),
        now,
      }),
    ).toBe('stale');
    expect(
      computeFreshnessStatus({
        matchStatus: 'live',
        providerUpdatedAt: null,
        lastSyncedAt: null,
        syncFailed: true,
        now,
      }),
    ).toBe('unavailable');
  });

  it('serves /api/live/status and /api/live/matches honestly without exposing API keys', async () => {
    const secretToken = 'sm_super_secret_token_do_not_leak';
    const provider = new SportmonksCricketProvider({
      apiKey: secretToken,
      fetchImpl: mockFetch({ data: [MOCK_FIXTURE] }),
    });
    const bundle = createAppBundle(
      { ...getEnv(), CRICKET_PROVIDER: 'sportmonks', CRICKET_API_KEY: secretToken },
      { cricketProvider: provider },
    );

    const statusRes = await request(bundle.app).get('/api/live/status');
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.configured).toBe(true);
    expect(JSON.stringify(statusRes.body)).not.toContain(secretToken);

    const matchesRes = await request(bundle.app).get(
      '/api/live/matches?filter=live&format=T20&category=international',
    );
    expect(matchesRes.status).toBe(200);
    expect(matchesRes.body.matches).toHaveLength(1);
    expect(matchesRes.body.matches[0].homeTeam.name).toBe('India');

    // Non-matching filter returns empty array, never fake matches.
    const emptyRes = await request(bundle.app).get('/api/live/matches?filter=live&format=TEST');
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.body.matches).toEqual([]);
  });

  it('strictly forbids running the local cricket simulator on real provider-backed matches (403)', async () => {
    const simRepo = new InMemorySimulatorRepository();
    const simLock = new InMemorySimulatorLock();
    const realMatch = await simRepo.createMatch({
      slug: 'real-98765',
      mode: 'real',
      name: 'India vs Australia',
      homeTeam: 'India',
      awayTeam: 'Australia',
      oversPerInnings: 20,
      maxWickets: 10,
    });
    const sim = new SimulatorService(simRepo, simLock);

    await expect(sim.stepMatch(realMatch.id, { count: 1 })).rejects.toMatchObject({
      statusCode: 403,
      code: 'SIMULATOR_FORBIDDEN_ON_REAL_MATCH',
    });
  });
});
