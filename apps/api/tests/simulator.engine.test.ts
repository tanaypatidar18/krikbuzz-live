import { describe, expect, it } from 'vitest';
import {
  calculateEconomy,
  calculateRunRate,
  calculateStrikeRate,
  createSeededRng,
  evaluateLifecycleAfterDelivery,
  formatOvers,
  generateNextDelivery,
  reconstructMatchScoreboard,
} from '../src/simulator/simulator.engine.js';
import type {
  BallExtraType,
  StoredBallRecord,
  StoredInningsRecord,
  StoredMatchRecord,
  WicketType,
} from '../src/simulator/simulator.types.js';

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`Expected ${label} to be defined.`);
  }
  return value;
}

function makeFixtures(overrides: Partial<StoredMatchRecord> = {}) {
  const now = new Date('2026-12-22T12:00:00Z');
  const match: StoredMatchRecord = {
    id: 'm-1',
    slug: 'demo',
    name: 'Unit Test Match',
    status: 'live',
    homeTeam: 'Mumbai Mariners',
    awayTeam: 'Bengaluru Strikers',
    oversPerInnings: 2,
    maxWickets: 10,
    targetRuns: null,
    resultSummary: null,
    currentInnings: 1,
    currentCycle: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  const inn1: StoredInningsRecord = {
    id: 'i-1',
    matchId: 'm-1',
    inningsNumber: 1,
    battingTeam: match.awayTeam,
    status: 'in_progress',
    createdAt: now,
  };
  const inn2: StoredInningsRecord = {
    id: 'i-2',
    matchId: 'm-1',
    inningsNumber: 2,
    battingTeam: match.homeTeam,
    status: 'not_started',
    createdAt: now,
  };
  return { match, inn1, inn2, now };
}

function makeBall(
  seq: number,
  inningsId: string,
  partial: {
    runsBat?: number;
    extras?: number;
    extraType?: BallExtraType;
    isLegal?: boolean;
    isWicket?: boolean;
    wicketType?: WicketType | null;
    batter?: string;
    nonStriker?: string | null;
    dismissedBatter?: string | null;
    bowler?: string;
  } = {},
): StoredBallRecord {
  const runsBat = partial.runsBat ?? 0;
  const extras = partial.extras ?? 0;
  return {
    id: `b-${seq}`,
    matchId: 'm-1',
    inningsId,
    seq,
    overNumber: 0,
    ballNumber: seq,
    runsBat,
    extras,
    extraType: partial.extraType ?? 'none',
    totalRuns: runsBat + extras,
    isLegal: partial.isLegal ?? true,
    isWicket: partial.isWicket ?? false,
    wicketType: partial.wicketType ?? null,
    batter: partial.batter ?? 'Pranav Hegde',
    nonStriker: partial.nonStriker ?? 'Karthik Subramanian',
    dismissedBatter: partial.dismissedBatter ?? null,
    bowler: partial.bowler ?? 'Ishaan Kapoor',
    createdAt: new Date('2026-12-22T12:00:00Z'),
  };
}

describe('Cricket formatting & rate helpers', () => {
  it('formats integer legal balls in cricket overs notation', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(1)).toBe('0.1');
    expect(formatOvers(5)).toBe('0.5');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(7)).toBe('1.1');
    expect(formatOvers(120)).toBe('20.0');
  });

  it('handles zero legal balls safely for run rate, strike rate, and economy', () => {
    expect(calculateRunRate(0, 0)).toBe(0);
    expect(calculateRunRate(4, 0)).toBe(0);
    expect(calculateRunRate(18, 12)).toBe(9);
    expect(calculateStrikeRate(0, 0)).toBe(0);
    expect(calculateStrikeRate(6, 4)).toBe(150);
    expect(calculateEconomy(1, 0)).toBe(0);
    expect(calculateEconomy(8, 6)).toBe(8);
  });
});

describe('Ball outcomes, extras, wickets, batter & bowler stats', () => {
  it('scores dot, single, double, four, and six correctly with strike rotation', () => {
    const { match, inn1, inn2 } = makeFixtures();
    const balls = [
      makeBall(1, inn1.id, {
        runsBat: 0,
        batter: 'Pranav Hegde',
        nonStriker: 'Karthik Subramanian',
      }),
      makeBall(2, inn1.id, {
        runsBat: 1,
        batter: 'Pranav Hegde',
        nonStriker: 'Karthik Subramanian',
      }),
      makeBall(3, inn1.id, {
        runsBat: 2,
        batter: 'Karthik Subramanian',
        nonStriker: 'Pranav Hegde',
      }),
      makeBall(4, inn1.id, {
        runsBat: 4,
        batter: 'Karthik Subramanian',
        nonStriker: 'Pranav Hegde',
      }),
      makeBall(5, inn1.id, {
        runsBat: 6,
        batter: 'Karthik Subramanian',
        nonStriker: 'Pranav Hegde',
      }),
    ];

    const board = reconstructMatchScoreboard(match, [inn1, inn2], balls);
    const i1 = must(board.innings[0], 'innings 1');
    expect(i1.runs).toBe(13);
    expect(i1.legalBalls).toBe(5);
    expect(i1.overs).toBe('0.5');

    const pranav = must(
      i1.batters.find((b) => b.name === 'Pranav Hegde'),
      'Pranav Hegde stats',
    );
    const karthik = must(
      i1.batters.find((b) => b.name === 'Karthik Subramanian'),
      'Karthik Subramanian stats',
    );
    expect(pranav).toMatchObject({ runs: 1, balls: 2, fours: 0, sixes: 0, isOnStrike: false });
    expect(karthik).toMatchObject({ runs: 12, balls: 3, fours: 1, sixes: 1, isOnStrike: true });

    const bowler = must(i1.bowlers[0], 'opening bowler');
    expect(bowler).toMatchObject({ legalBalls: 5, runsConceded: 13, wickets: 0, economy: 15.6 });
  });

  it('handles multiple wides and no-balls without counting as legal deliveries', () => {
    const { match, inn1, inn2 } = makeFixtures();
    const balls = [
      makeBall(1, inn1.id, { extraType: 'wide', extras: 1, isLegal: false }),
      makeBall(2, inn1.id, { extraType: 'wide', extras: 2, isLegal: false }),
      makeBall(3, inn1.id, { extraType: 'no_ball', extras: 1, runsBat: 4, isLegal: false }),
      makeBall(4, inn1.id, { runsBat: 0, isLegal: true }),
    ];

    const board = reconstructMatchScoreboard(match, [inn1, inn2], balls);
    const i1 = must(board.innings[0], 'innings 1');
    expect(i1.runs).toBe(8);
    expect(i1.extras).toBe(4);
    expect(i1.legalBalls).toBe(1);
    expect(i1.overs).toBe('0.1');

    const striker = must(
      i1.batters.find((b) => b.name === 'Pranav Hegde'),
      'Pranav Hegde stats',
    );
    expect(striker.balls).toBe(2);
    expect(striker.runs).toBe(4);
    expect(striker.fours).toBe(1);

    const bowler = must(i1.bowlers[0], 'opening bowler');
    expect(bowler.runsConceded).toBe(8);
    expect(bowler.extrasConceded).toBe(4);
    expect(bowler.legalBalls).toBe(1);
  });

  it('handles byes and leg-byes as legal, faced by batter, NOT charged to bowler', () => {
    const { match, inn1, inn2 } = makeFixtures();
    const balls = [
      makeBall(1, inn1.id, {
        extraType: 'bye',
        extras: 1,
        isLegal: true,
        batter: 'Pranav Hegde',
        nonStriker: 'Karthik Subramanian',
      }),
      makeBall(2, inn1.id, {
        extraType: 'leg_bye',
        extras: 2,
        isLegal: true,
        batter: 'Karthik Subramanian',
        nonStriker: 'Pranav Hegde',
      }),
    ];

    const board = reconstructMatchScoreboard(match, [inn1, inn2], balls);
    const i1 = must(board.innings[0], 'innings 1');
    expect(i1.runs).toBe(3);
    expect(i1.extras).toBe(3);
    expect(i1.legalBalls).toBe(2);

    const bowler = must(i1.bowlers[0], 'opening bowler');
    expect(bowler.runsConceded).toBe(0);
    expect(bowler.extrasConceded).toBe(0);
    expect(bowler.legalBalls).toBe(2);

    const pranav = must(
      i1.batters.find((b) => b.name === 'Pranav Hegde'),
      'Pranav Hegde stats',
    );
    expect(pranav).toMatchObject({ runs: 0, balls: 1 });
  });

  it('credits bowled/caught/lbw/stumped to bowler, excludes run_out and retired_hurt', () => {
    const { match, inn1, inn2 } = makeFixtures();
    const balls = [
      makeBall(1, inn1.id, {
        isWicket: true,
        wicketType: 'bowled',
        dismissedBatter: 'Pranav Hegde',
      }),
      makeBall(2, inn1.id, {
        isWicket: true,
        wicketType: 'caught',
        batter: 'Vikram Shetty',
        dismissedBatter: 'Vikram Shetty',
      }),
      makeBall(3, inn1.id, {
        isWicket: true,
        wicketType: 'lbw',
        batter: 'Nikhil Verma',
        dismissedBatter: 'Nikhil Verma',
      }),
      makeBall(4, inn1.id, {
        isWicket: true,
        wicketType: 'stumped',
        batter: 'Siddharth Rao',
        dismissedBatter: 'Siddharth Rao',
      }),
      makeBall(5, inn1.id, {
        isWicket: true,
        wicketType: 'run_out',
        batter: 'Pranav Mehta',
        nonStriker: 'Karthik Subramanian',
        dismissedBatter: 'Karthik Subramanian',
      }),
      makeBall(6, inn1.id, {
        isWicket: false,
        wicketType: 'retired_hurt',
        batter: 'Pranav Mehta',
        nonStriker: 'Surya Krishnan',
        dismissedBatter: 'Pranav Mehta',
      }),
    ];

    const board = reconstructMatchScoreboard(match, [inn1, inn2], balls);
    const i1 = must(board.innings[0], 'innings 1');
    const bowler = must(i1.bowlers[0], 'opening bowler');
    expect(i1.wickets).toBe(5);
    expect(bowler.wickets).toBe(4);
    expect(bowler.maidens).toBe(1);
    expect(i1.overs).toBe('1.0');
    expect(i1.batters.find((b) => b.name === 'Karthik Subramanian')?.status).toBe('out');
    expect(i1.batters.find((b) => b.name === 'Pranav Mehta')?.status).toBe('retired_hurt');
    expect(i1.currentBowler).not.toBe('Ishaan Kapoor');
  });

  it('completes innings on final wicket and transitions match correctly', () => {
    const { match, inn1, inn2 } = makeFixtures({ maxWickets: 2, oversPerInnings: 2 });
    const balls = [
      makeBall(1, inn1.id, { runsBat: 4 }),
      makeBall(2, inn1.id, {
        isWicket: true,
        wicketType: 'bowled',
        dismissedBatter: 'Pranav Hegde',
      }),
      makeBall(3, inn1.id, {
        isWicket: true,
        wicketType: 'caught',
        batter: 'Vikram Shetty',
        dismissedBatter: 'Vikram Shetty',
      }),
    ];

    const board = reconstructMatchScoreboard(match, [inn1, inn2], balls);
    const i1 = must(board.innings[0], 'innings 1');
    expect(i1.status).toBe('completed');

    const lifecycle = evaluateLifecycleAfterDelivery({
      inningsNumber: 1,
      updatedInnings: i1,
      firstInningsRuns: null,
      targetRuns: null,
      maxWickets: 2,
      oversPerInnings: 2,
    });
    expect(lifecycle).toEqual({
      inningsCompleted: true,
      nextMatchStatus: 'innings_break',
      nextCurrentInnings: 2,
      nextTargetRuns: 5,
      resultSummary: null,
    });
  });

  it('determines win by wickets, win by runs, and match tie accurately', () => {
    const { match, inn1, inn2 } = makeFixtures({ maxWickets: 10, oversPerInnings: 1 });
    const inn1Done: StoredInningsRecord = { ...inn1, status: 'completed' };
    const inn2Live: StoredInningsRecord = { ...inn2, status: 'in_progress' };

    const winChase = reconstructMatchScoreboard(
      { ...match, currentInnings: 2, targetRuns: 7 },
      [inn1Done, inn2Live],
      [
        makeBall(1, inn1Done.id, { runsBat: 6 }),
        makeBall(2, inn2Live.id, { runsBat: 6 }),
        makeBall(3, inn2Live.id, { runsBat: 2 }),
      ],
    );
    expect(
      evaluateLifecycleAfterDelivery({
        inningsNumber: 2,
        updatedInnings: must(winChase.innings[1], 'innings 2 win'),
        firstInningsRuns: 6,
        targetRuns: 7,
        maxWickets: 10,
        oversPerInnings: 1,
      }).resultSummary,
    ).toBe('Mumbai Mariners won by 10 wickets');

    const tiedBoard = reconstructMatchScoreboard(
      { ...match, currentInnings: 2, targetRuns: 7 },
      [inn1Done, inn2Live],
      [
        makeBall(1, inn1Done.id, { runsBat: 6 }),
        ...Array.from({ length: 6 }, (_, idx) => makeBall(idx + 2, inn2Live.id, { runsBat: 1 })),
      ],
    );
    expect(
      evaluateLifecycleAfterDelivery({
        inningsNumber: 2,
        updatedInnings: must(tiedBoard.innings[1], 'innings 2 tie'),
        firstInningsRuns: 6,
        targetRuns: 7,
        maxWickets: 10,
        oversPerInnings: 1,
      }).resultSummary,
    ).toBe('Match tied');

    const runWinBoard = reconstructMatchScoreboard(
      { ...match, currentInnings: 2, targetRuns: 7 },
      [inn1Done, inn2Live],
      [
        makeBall(1, inn1Done.id, { runsBat: 6 }),
        ...Array.from({ length: 6 }, (_, idx) => makeBall(idx + 2, inn2Live.id, { runsBat: 0 })),
      ],
    );
    expect(
      evaluateLifecycleAfterDelivery({
        inningsNumber: 2,
        updatedInnings: must(runWinBoard.innings[1], 'innings 2 run win'),
        firstInningsRuns: 6,
        targetRuns: 7,
        maxWickets: 10,
        oversPerInnings: 1,
      }).resultSummary,
    ).toBe('Bengaluru Strikers won by 6 runs');
  });

  it('generates deterministic, valid deliveries for a given seed', () => {
    const { match, inn1, inn2 } = makeFixtures();
    const board = reconstructMatchScoreboard(match, [inn1, inn2], []);
    const i1 = must(board.innings[0], 'innings 1');
    const a = generateNextDelivery(i1, 1, createSeededRng('seed-42'));
    const b = generateNextDelivery(i1, 1, createSeededRng('seed-42'));
    expect(a).toEqual(b);
    expect(a.totalRuns).toBe(a.runsBat + a.extras);
  });
});
