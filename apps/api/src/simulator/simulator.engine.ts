import {
  BOWLER_CREDITED_WICKETS,
  EXTRAS_CHARGED_TO_BOWLER,
  EXTRAS_NOT_FACED,
  getBowlingAttack,
  getTeamSquad,
} from './simulator.config.js';
import type {
  BallExtraType,
  BatterStats,
  BowlerStats,
  DeliveryDraft,
  InningsScoreboard,
  InningsStatus,
  MatchStatus,
  ReconstructedMatchScoreboard,
  StoredBallRecord,
  StoredInningsRecord,
  StoredMatchRecord,
  WicketType,
} from './simulator.types.js';

// ---------------------------------------------------------------------------
// Deterministic Seeded PRNG (FNV-1a hash + Mulberry32)
// ---------------------------------------------------------------------------

export function createSeededRng(seed: string): () => number {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  let state = hash >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Pure Formatting & Rate Helpers (Integer legalBalls ONLY — never float overs)
// ---------------------------------------------------------------------------

export function formatOvers(legalBalls: number): string {
  const safeBalls = Math.max(0, Math.trunc(legalBalls));
  return `${Math.floor(safeBalls / 6)}.${safeBalls % 6}`;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function calculateRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return round2((runs * 6) / legalBalls);
}

export function calculateStrikeRate(runs: number, ballsFaced: number): number {
  if (ballsFaced <= 0) return 0;
  return round2((runs * 100) / ballsFaced);
}

export function calculateEconomy(runsConceded: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return round2((runsConceded * 6) / legalBalls);
}

// ---------------------------------------------------------------------------
// Mutable Internal Accumulator (purely local to reconstruction reducer)
// ---------------------------------------------------------------------------

interface MutableBatter {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  status: 'batting' | 'out' | 'retired_hurt';
  dismissal: string | null;
}

interface MutableBowler {
  name: string;
  legalBalls: number;
  maidens: number;
  runsConceded: number;
  wickets: number;
  extrasConceded: number;
}

interface MutableInningsState {
  id: string;
  inningsNumber: number;
  battingTeam: string;
  bowlingTeam: string;
  squad: readonly string[];
  bowlingAttack: readonly string[];
  status: InningsStatus;
  runs: number;
  wickets: number;
  legalBalls: number;
  extras: number;
  striker: string;
  nonStriker: string;
  currentBowler: string;
  nextBatterIndex: number;
  lastCompletedBowler: string | null;
  currentOverBowlerRuns: number;
  batters: Map<string, MutableBatter>;
  bowlers: Map<string, MutableBowler>;
}

function getOrCreateBatter(state: MutableInningsState, name: string): MutableBatter {
  const existing = state.batters.get(name);
  if (existing) return existing;
  const created: MutableBatter = {
    name,
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    status: 'batting',
    dismissal: null,
  };
  state.batters.set(name, created);
  return created;
}

function getOrCreateBowler(state: MutableInningsState, name: string): MutableBowler {
  const existing = state.bowlers.get(name);
  if (existing) return existing;
  const created: MutableBowler = {
    name,
    legalBalls: 0,
    maidens: 0,
    runsConceded: 0,
    wickets: 0,
    extrasConceded: 0,
  };
  state.bowlers.set(name, created);
  return created;
}

function initMutableInnings(
  innings: StoredInningsRecord,
  bowlingTeam: string,
): MutableInningsState {
  const squad = getTeamSquad(innings.battingTeam);
  const bowlingAttack = getBowlingAttack(bowlingTeam);
  const openerOne = squad[0] ?? `${innings.battingTeam} Opener 1`;
  const openerTwo = squad[1] ?? `${innings.battingTeam} Opener 2`;
  const openingBowler = bowlingAttack[0] ?? `${bowlingTeam} Bowler 1`;

  const state: MutableInningsState = {
    id: innings.id,
    inningsNumber: innings.inningsNumber,
    battingTeam: innings.battingTeam,
    bowlingTeam,
    squad,
    bowlingAttack,
    status: innings.status,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: 0,
    striker: openerOne,
    nonStriker: openerTwo,
    currentBowler: openingBowler,
    nextBatterIndex: 2,
    lastCompletedBowler: null,
    currentOverBowlerRuns: 0,
    batters: new Map(),
    bowlers: new Map(),
  };

  getOrCreateBatter(state, openerOne);
  getOrCreateBatter(state, openerTwo);
  getOrCreateBowler(state, openingBowler);
  return state;
}

function formatDismissal(ball: {
  readonly wicketType: WicketType | null;
  readonly bowler: string;
}): string {
  switch (ball.wicketType) {
    case 'bowled':
      return `b ${ball.bowler}`;
    case 'caught':
      return `c field b ${ball.bowler}`;
    case 'lbw':
      return `lbw b ${ball.bowler}`;
    case 'stumped':
      return `st wk b ${ball.bowler}`;
    case 'hit_wicket':
      return `hit wicket b ${ball.bowler}`;
    case 'run_out':
      return 'run out';
    case 'retired_hurt':
      return 'retired hurt';
    case 'obstructing_field':
      return 'obstructing field';
    default:
      return 'out';
  }
}

export function isBowlerCreditedWicket(wicketType: WicketType | null): boolean {
  return wicketType !== null && BOWLER_CREDITED_WICKETS.has(wicketType);
}

/**
 * Applies a single delivery to an innings accumulator using official cricket rules.
 * Used identically for live simulation stepping AND scoreboard reconstruction.
 */
export function applyDeliveryToInnings(
  state: MutableInningsState,
  ball: {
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
  },
  maxWickets: number,
  oversPerInnings: number,
): void {
  state.status = 'in_progress';
  state.striker = ball.batter;
  if (ball.nonStriker) {
    state.nonStriker = ball.nonStriker;
  }
  state.currentBowler = ball.bowler;

  const strikerStats = getOrCreateBatter(state, ball.batter);
  getOrCreateBatter(state, state.nonStriker);
  const bowlerStats = getOrCreateBowler(state, ball.bowler);

  // Team totals
  state.runs += ball.totalRuns;
  state.extras += ball.extras;

  // Ball faced: wide does NOT count; no-ball, bye, leg-bye, and normal DO count.
  if (!EXTRAS_NOT_FACED.has(ball.extraType)) {
    strikerStats.balls += 1;
  }

  // Batter runs exclude all extras.
  strikerStats.runs += ball.runsBat;
  if (ball.runsBat === 4) strikerStats.fours += 1;
  if (ball.runsBat === 6) strikerStats.sixes += 1;

  // Bowler conceded runs: wides and no-balls count; byes and leg-byes do NOT.
  const chargedToBowler = EXTRAS_CHARGED_TO_BOWLER.has(ball.extraType) ? ball.totalRuns : 0;
  bowlerStats.runsConceded += chargedToBowler;
  state.currentOverBowlerRuns += chargedToBowler;

  if (ball.extraType === 'wide' || ball.extraType === 'no_ball') {
    bowlerStats.extrasConceded += ball.extras;
  }

  if (ball.isLegal) {
    state.legalBalls += 1;
    bowlerStats.legalBalls += 1;
  }

  // Dismissals & non-dismissal retirements
  const isRetiredHurt = ball.wicketType === 'retired_hurt';
  if (isRetiredHurt) {
    const outName = ball.dismissedBatter ?? ball.batter;
    const outBatter = getOrCreateBatter(state, outName);
    outBatter.status = 'retired_hurt';
    outBatter.dismissal = 'retired hurt';
  } else if (ball.isWicket) {
    state.wickets += 1;
    if (isBowlerCreditedWicket(ball.wicketType)) {
      bowlerStats.wickets += 1;
    }

    const outName = ball.dismissedBatter ?? ball.batter;
    const outBatter = getOrCreateBatter(state, outName);
    outBatter.status = 'out';
    outBatter.dismissal = formatDismissal(ball);
  }

  // Strike rotation from runs completed between the wickets
  let runsForRotation = 0;
  if (ball.extraType === 'wide') {
    runsForRotation = Math.max(0, ball.extras - 1);
  } else if (ball.extraType === 'bye' || ball.extraType === 'leg_bye') {
    runsForRotation = ball.extras;
  } else {
    runsForRotation = ball.runsBat;
  }

  if (runsForRotation % 2 === 1) {
    const prevStriker = state.striker;
    state.striker = state.nonStriker;
    state.nonStriker = prevStriker;
  }

  // Replace dismissed / retired-hurt batter if innings can continue
  if ((ball.isWicket || isRetiredHurt) && state.wickets < maxWickets) {
    const outName = ball.dismissedBatter ?? ball.batter;
    const replacement = state.squad[state.nextBatterIndex];
    if (replacement) {
      state.nextBatterIndex += 1;
      getOrCreateBatter(state, replacement);
      if (state.striker === outName) {
        state.striker = replacement;
      } else if (state.nonStriker === outName) {
        state.nonStriker = replacement;
      }
    }
  }

  // Over completion (every 6th legal delivery)
  if (ball.isLegal && state.legalBalls % 6 === 0) {
    if (state.currentOverBowlerRuns === 0) {
      bowlerStats.maidens += 1;
    }
    state.currentOverBowlerRuns = 0;
    state.lastCompletedBowler = state.currentBowler;

    // Swap strike at end of over
    const prevStriker = state.striker;
    state.striker = state.nonStriker;
    state.nonStriker = prevStriker;

    // Rotate bowler cleanly (never bowls consecutive overs)
    const completedOvers = Math.floor(state.legalBalls / 6);
    const attack = state.bowlingAttack;
    if (attack.length > 0) {
      let nextIdx = completedOvers % attack.length;
      if (attack[nextIdx] === state.lastCompletedBowler && attack.length > 1) {
        nextIdx = (nextIdx + 1) % attack.length;
      }
      const nextBowler = attack[nextIdx];
      if (nextBowler) {
        state.currentBowler = nextBowler;
        getOrCreateBowler(state, nextBowler);
      }
    }
  }

  // Innings completion check
  if (state.wickets >= maxWickets || state.legalBalls >= oversPerInnings * 6) {
    state.status = 'completed';
  }
}

function finalizeInnings(state: MutableInningsState): InningsScoreboard {
  const batters: BatterStats[] = Array.from(state.batters.values()).map((b) => ({
    name: b.name,
    runs: b.runs,
    balls: b.balls,
    fours: b.fours,
    sixes: b.sixes,
    strikeRate: calculateStrikeRate(b.runs, b.balls),
    status: b.status,
    isOnStrike: b.status === 'batting' && b.name === state.striker,
    dismissal: b.dismissal,
  }));

  const bowlers: BowlerStats[] = Array.from(state.bowlers.values()).map((b) => ({
    name: b.name,
    legalBalls: b.legalBalls,
    overs: formatOvers(b.legalBalls),
    maidens: b.maidens,
    runsConceded: b.runsConceded,
    wickets: b.wickets,
    extrasConceded: b.extrasConceded,
    economy: calculateEconomy(b.runsConceded, b.legalBalls),
    isCurrent: b.name === state.currentBowler,
  }));

  return {
    id: state.id,
    inningsNumber: state.inningsNumber,
    battingTeam: state.battingTeam,
    bowlingTeam: state.bowlingTeam,
    status: state.status,
    runs: state.runs,
    wickets: state.wickets,
    legalBalls: state.legalBalls,
    overs: formatOvers(state.legalBalls),
    extras: state.extras,
    runRate: calculateRunRate(state.runs, state.legalBalls),
    striker: state.striker,
    nonStriker: state.nonStriker,
    currentBowler: state.currentBowler,
    nextBatterIndex: state.nextBatterIndex,
    lastCompletedBowler: state.lastCompletedBowler,
    batters,
    bowlers,
  };
}

/**
 * Reconstructs the entire match scoreboard purely from persisted deliveries.
 * Database `balls` ordered by ascending `seq` are the single source of truth.
 */
export function reconstructMatchScoreboard(
  match: StoredMatchRecord,
  inningsRows: readonly StoredInningsRecord[],
  balls: readonly StoredBallRecord[],
): ReconstructedMatchScoreboard {
  const sortedInnings = [...inningsRows].sort((a, b) => a.inningsNumber - b.inningsNumber);
  const sortedBalls = [...balls].sort((a, b) => a.seq - b.seq);

  const states = new Map<string, MutableInningsState>();
  for (const inn of sortedInnings) {
    const bowlingTeam = inn.battingTeam === match.homeTeam ? match.awayTeam : match.homeTeam;
    states.set(inn.id, initMutableInnings(inn, bowlingTeam));
  }

  for (const ball of sortedBalls) {
    const innState = states.get(ball.inningsId);
    if (!innState) continue;
    applyDeliveryToInnings(innState, ball, match.maxWickets, match.oversPerInnings);
  }

  const inningsScoreboards = sortedInnings
    .map((inn) => states.get(inn.id))
    .filter((s): s is MutableInningsState => s !== undefined)
    .map((state) => finalizeInnings(state));

  const first = inningsScoreboards.find((i) => i.inningsNumber === 1);
  const second = inningsScoreboards.find((i) => i.inningsNumber === 2);

  const targetRuns =
    match.targetRuns ?? (first && first.status === 'completed' ? first.runs + 1 : null);

  let requiredRuns: number | null = null;
  let ballsRemaining: number | null = null;
  let requiredRunRate: number | null = null;

  if (targetRuns !== null && second) {
    requiredRuns = Math.max(0, targetRuns - second.runs);
    ballsRemaining = Math.max(0, match.oversPerInnings * 6 - second.legalBalls);
    requiredRunRate = ballsRemaining > 0 ? round2((requiredRuns * 6) / ballsRemaining) : null;
  }

  const active =
    inningsScoreboards.find((i) => i.inningsNumber === match.currentInnings) ??
    inningsScoreboards[inningsScoreboards.length - 1] ??
    null;

  const lastSeq = sortedBalls.length > 0 ? (sortedBalls[sortedBalls.length - 1]?.seq ?? 0) : 0;

  return {
    id: match.id,
    slug: match.slug,
    name: match.name,
    status: match.status,
    homeTeam: match.homeTeam,
    awayTeam: match.awayTeam,
    oversPerInnings: match.oversPerInnings,
    maxWickets: match.maxWickets,
    currentInnings: match.currentInnings,
    targetRuns,
    requiredRuns,
    ballsRemaining,
    requiredRunRate,
    resultSummary: match.resultSummary,
    lastSeq,
    innings: inningsScoreboards,
    currentScore: active
      ? {
          battingTeam: active.battingTeam,
          runs: active.runs,
          wickets: active.wickets,
          legalBalls: active.legalBalls,
          overs: active.overs,
          runRate: active.runRate,
          currentBatters: active.batters.filter((b) => b.status === 'batting'),
          currentBowler: active.bowlers.find((b) => b.isCurrent) ?? null,
        }
      : null,
    recentDeliveries: sortedBalls.slice(-12).reverse(),
  };
}

// ---------------------------------------------------------------------------
// Realistic Cricket Delivery Generator (weighted T20 outcomes)
// ---------------------------------------------------------------------------

export function generateNextDelivery(
  innings: InningsScoreboard,
  nextSeq: number,
  rng: () => number,
): DeliveryDraft {
  const overNumber = Math.floor(innings.legalBalls / 6);
  const ballNumber = (innings.legalBalls % 6) + 1;
  const roll = rng();

  let extraType: BallExtraType = 'none';
  let runsBat = 0;
  let extras = 0;
  let isLegal = true;
  let isWicket = false;
  let wicketType: WicketType | null = null;
  let dismissedBatter: string | null = null;

  if (roll < 0.04) {
    // Wide delivery (illegal, bowler conceded, not faced)
    extraType = 'wide';
    isLegal = false;
    extras = rng() < 0.85 ? 1 : 2;
  } else if (roll < 0.06) {
    // No-ball (illegal, bowler conceded, IS faced; runsBat allowed, only run_out wicket)
    extraType = 'no_ball';
    isLegal = false;
    extras = 1;
    const hit = rng();
    if (hit < 0.45) runsBat = 0;
    else if (hit < 0.72) runsBat = 1;
    else if (hit < 0.85) runsBat = 2;
    else if (hit < 0.95) runsBat = 4;
    else runsBat = 6;
  } else if (roll < 0.085) {
    // Bye (legal, NOT charged to bowler, IS faced)
    extraType = 'bye';
    isLegal = true;
    extras = rng() < 0.75 ? 1 : 2;
  } else if (roll < 0.115) {
    // Leg-bye (legal, NOT charged to bowler, IS faced)
    extraType = 'leg_bye';
    isLegal = true;
    extras = rng() < 0.7 ? 1 : 2;
  } else if (roll < 0.165) {
    // Wicket on legal delivery
    isWicket = true;
    isLegal = true;
    const wRoll = rng();
    if (wRoll < 0.25) {
      wicketType = 'bowled';
      dismissedBatter = innings.striker;
    } else if (wRoll < 0.65) {
      wicketType = 'caught';
      dismissedBatter = innings.striker;
    } else if (wRoll < 0.8) {
      wicketType = 'lbw';
      dismissedBatter = innings.striker;
    } else if (wRoll < 0.9) {
      wicketType = 'stumped';
      dismissedBatter = innings.striker;
    } else {
      wicketType = 'run_out';
      dismissedBatter = rng() < 0.6 ? innings.striker : innings.nonStriker;
      runsBat = rng() < 0.7 ? 0 : 1;
    }
  } else if (roll < 0.44) {
    runsBat = 0;
  } else if (roll < 0.72) {
    runsBat = 1;
  } else if (roll < 0.83) {
    runsBat = 2;
  } else if (roll < 0.85) {
    runsBat = 3;
  } else if (roll < 0.945) {
    runsBat = 4;
  } else {
    runsBat = 6;
  }

  return {
    inningsId: innings.id,
    inningsNumber: innings.inningsNumber,
    seq: nextSeq,
    overNumber,
    ballNumber,
    runsBat,
    extras,
    extraType,
    totalRuns: runsBat + extras,
    isLegal,
    isWicket,
    wicketType,
    batter: innings.striker,
    nonStriker: innings.nonStriker,
    dismissedBatter,
    bowler: innings.currentBowler,
  };
}

/**
 * Evaluates match/innings lifecycle transition immediately after a delivery is applied.
 */
export function evaluateLifecycleAfterDelivery(params: {
  readonly inningsNumber: number;
  readonly updatedInnings: InningsScoreboard;
  readonly firstInningsRuns: number | null;
  readonly targetRuns: number | null;
  readonly maxWickets: number;
  readonly oversPerInnings: number;
}): {
  readonly inningsCompleted: boolean;
  readonly nextMatchStatus: MatchStatus;
  readonly nextCurrentInnings: number;
  readonly nextTargetRuns: number | null;
  readonly resultSummary: string | null;
} {
  const { inningsNumber, updatedInnings, maxWickets, oversPerInnings } = params;
  const targetRuns = params.targetRuns;

  const outOfResources =
    updatedInnings.wickets >= maxWickets || updatedInnings.legalBalls >= oversPerInnings * 6;

  if (inningsNumber === 1) {
    if (outOfResources) {
      return {
        inningsCompleted: true,
        nextMatchStatus: 'innings_break',
        nextCurrentInnings: 2,
        nextTargetRuns: updatedInnings.runs + 1,
        resultSummary: null,
      };
    }
    return {
      inningsCompleted: false,
      nextMatchStatus: 'live',
      nextCurrentInnings: 1,
      nextTargetRuns: null,
      resultSummary: null,
    };
  }

  // 2nd innings chase evaluation
  const effectiveTarget =
    targetRuns ?? (params.firstInningsRuns !== null ? params.firstInningsRuns + 1 : null);

  if (effectiveTarget !== null && updatedInnings.runs >= effectiveTarget) {
    const wicketsRemaining = Math.max(0, maxWickets - updatedInnings.wickets);
    return {
      inningsCompleted: true,
      nextMatchStatus: 'completed',
      nextCurrentInnings: 2,
      nextTargetRuns: effectiveTarget,
      resultSummary: `${updatedInnings.battingTeam} won by ${wicketsRemaining} wicket${wicketsRemaining === 1 ? '' : 's'}`,
    };
  }

  if (outOfResources) {
    const firstRuns =
      params.firstInningsRuns ?? (effectiveTarget !== null ? effectiveTarget - 1 : 0);
    if (updatedInnings.runs === firstRuns) {
      return {
        inningsCompleted: true,
        nextMatchStatus: 'completed',
        nextCurrentInnings: 2,
        nextTargetRuns: effectiveTarget,
        resultSummary: 'Match tied',
      };
    }
    const margin = Math.max(0, firstRuns - updatedInnings.runs);
    return {
      inningsCompleted: true,
      nextMatchStatus: 'completed',
      nextCurrentInnings: 2,
      nextTargetRuns: effectiveTarget,
      resultSummary: `${updatedInnings.bowlingTeam} won by ${margin} run${margin === 1 ? '' : 's'}`,
    };
  }

  return {
    inningsCompleted: false,
    nextMatchStatus: 'live',
    nextCurrentInnings: 2,
    nextTargetRuns: effectiveTarget,
    resultSummary: null,
  };
}
