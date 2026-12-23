import { randomUUID } from 'node:crypto';
import type { RealtimeEvent } from '@krikbuzz/shared';
import {
  compareOutboxRecords,
  type OutboxRepository,
  type PendingOutboxRecord,
} from '../../src/realtime/outbox.repository.js';
import { toBallBroadcastEvent } from '../../src/realtime/realtime.bus.js';
import {
  DEMO_AWAY_TEAM,
  DEMO_HOME_TEAM,
  DEMO_MATCH_NAME,
  DEMO_MATCH_SLUG,
  DEMO_MAX_WICKETS,
  DEMO_OVERS_PER_INNINGS,
} from '../../src/simulator/simulator.config.js';
import {
  createSeededRng,
  evaluateLifecycleAfterDelivery,
  generateNextDelivery,
  reconstructMatchScoreboard,
} from '../../src/simulator/simulator.engine.js';
import type { SimulatorLock } from '../../src/simulator/simulator.lock.js';
import {
  MatchCompletedError,
  type SimulatorRepository,
  type StepTransactionResult,
} from '../../src/simulator/simulator.repository.js';
import type {
  MatchStatus,
  StoredBallRecord,
  StoredInningsRecord,
  StoredMatchRecord,
} from '../../src/simulator/simulator.types.js';

export class InMemorySimulatorLock implements SimulatorLock {
  private readonly holders = new Map<string, string>();

  async acquire(matchId: string, ownerId: string): Promise<boolean> {
    const current = this.holders.get(matchId);
    if (current && current !== ownerId) {
      return false;
    }
    this.holders.set(matchId, ownerId);
    return true;
  }

  async release(matchId: string, ownerId: string): Promise<void> {
    if (this.holders.get(matchId) === ownerId) {
      this.holders.delete(matchId);
    }
  }
}

interface StoredOutboxRow {
  id: string;
  matchId: string;
  seq: number;
  eventType: string;
  payload: RealtimeEvent;
  status: 'pending' | 'published' | 'failed';
  attempts: number;
  lastError: string | null;
  nextAttemptAt: Date;
  publishedAt: Date | null;
  createdAt: Date;
}

export class InMemoryOutboxRepository implements OutboxRepository {
  public readonly rows: StoredOutboxRow[] = [];

  enqueue(matchId: string, seq: number, eventType: string, payload: RealtimeEvent): void {
    const exists = this.rows.some(
      (r) => r.matchId === matchId && r.eventType === eventType && r.seq === seq,
    );
    if (exists) return;
    this.rows.push({
      id: randomUUID(),
      matchId,
      seq,
      eventType,
      payload,
      status: 'pending',
      attempts: 0,
      lastError: null,
      nextAttemptAt: new Date(0),
      publishedAt: null,
      createdAt: new Date(),
    });
  }

  deleteByMatch(matchId: string): void {
    for (let i = this.rows.length - 1; i >= 0; i -= 1) {
      if (this.rows[i]?.matchId === matchId) {
        this.rows.splice(i, 1);
      }
    }
  }

  async fetchPending(limit: number): Promise<PendingOutboxRecord[]> {
    const now = Date.now();
    return this.rows
      .filter((r) => r.status === 'pending' && r.nextAttemptAt.getTime() <= now)
      .map((r) => ({
        id: r.id,
        matchId: r.matchId,
        seq: r.seq,
        eventType: r.eventType,
        payload: r.payload,
        attempts: r.attempts,
        createdAt: r.createdAt,
      }))
      .sort(compareOutboxRecords)
      .slice(0, limit);
  }

  async countPending(): Promise<number> {
    return this.rows.filter((r) => r.status === 'pending').length;
  }

  async markPublished(id: string): Promise<void> {
    const row = this.rows.find((r) => r.id === id);
    if (row) {
      row.status = 'published';
      row.publishedAt = new Date();
      row.lastError = null;
    }
  }

  async scheduleRetry(
    id: string,
    attempts: number,
    nextAttemptAt: Date,
    errorMessage: string,
  ): Promise<void> {
    const row = this.rows.find((r) => r.id === id);
    if (row) {
      row.attempts = attempts;
      row.nextAttemptAt = nextAttemptAt;
      row.lastError = errorMessage;
    }
  }

  async markFailed(id: string, attempts: number, errorMessage: string): Promise<void> {
    const row = this.rows.find((r) => r.id === id);
    if (row) {
      row.status = 'failed';
      row.attempts = attempts;
      row.lastError = errorMessage;
    }
  }
}

export class InMemorySimulatorRepository implements SimulatorRepository {
  private readonly matches = new Map<string, StoredMatchRecord>();
  private readonly innings = new Map<string, StoredInningsRecord[]>();
  private readonly balls = new Map<string, StoredBallRecord[]>();

  constructor(private readonly outbox?: InMemoryOutboxRepository) {}

  async createMatch(overrides: Partial<StoredMatchRecord> = {}): Promise<StoredMatchRecord> {
    const now = new Date();
    const match: StoredMatchRecord = {
      id: overrides.id ?? randomUUID(),
      slug: overrides.slug ?? null,
      mode: overrides.mode ?? 'demo',
      name: overrides.name ?? DEMO_MATCH_NAME,
      status: overrides.status ?? 'scheduled',
      homeTeam: overrides.homeTeam ?? DEMO_HOME_TEAM,
      awayTeam: overrides.awayTeam ?? DEMO_AWAY_TEAM,
      oversPerInnings: overrides.oversPerInnings ?? DEMO_OVERS_PER_INNINGS,
      maxWickets: overrides.maxWickets ?? DEMO_MAX_WICKETS,
      targetRuns: overrides.targetRuns ?? null,
      resultSummary: overrides.resultSummary ?? null,
      currentInnings: overrides.currentInnings ?? 1,
      currentCycle: overrides.currentCycle ?? 0,
      createdAt: now,
      updatedAt: now,
    };
    this.matches.set(match.id, match);
    this.innings.set(match.id, [
      {
        id: randomUUID(),
        matchId: match.id,
        inningsNumber: 1,
        battingTeam: match.awayTeam,
        status: 'not_started',
        createdAt: now,
      },
      {
        id: randomUUID(),
        matchId: match.id,
        inningsNumber: 2,
        battingTeam: match.homeTeam,
        status: 'not_started',
        createdAt: now,
      },
    ]);
    this.balls.set(match.id, []);
    return match;
  }

  async ensureDemoMatch(): Promise<StoredMatchRecord> {
    for (const match of this.matches.values()) {
      if (match.slug === DEMO_MATCH_SLUG) return match;
    }
    return this.createMatch({ slug: DEMO_MATCH_SLUG });
  }

  async listMatches(): Promise<StoredMatchRecord[]> {
    return Array.from(this.matches.values());
  }

  async findMatchByIdOrSlug(idOrSlug: string): Promise<StoredMatchRecord | null> {
    const byId = this.matches.get(idOrSlug);
    if (byId) return byId;
    for (const match of this.matches.values()) {
      if (match.slug === idOrSlug) return match;
    }
    return null;
  }

  async getInnings(matchId: string): Promise<StoredInningsRecord[]> {
    return [...(this.innings.get(matchId) ?? [])];
  }

  async getBalls(matchId: string, sinceSeq = 0): Promise<StoredBallRecord[]> {
    return (this.balls.get(matchId) ?? [])
      .filter((b) => b.seq > sinceSeq)
      .sort((a, b) => a.seq - b.seq);
  }

  async updateMatchStatus(matchId: string, status: MatchStatus): Promise<StoredMatchRecord> {
    const match = this.matches.get(matchId);
    if (!match) throw new Error('Match not found');
    const updated: StoredMatchRecord = { ...match, status, updatedAt: new Date() };
    this.matches.set(matchId, updated);
    return updated;
  }

  async resetMatch(matchId: string): Promise<StoredMatchRecord> {
    const match = this.matches.get(matchId);
    if (!match) throw new Error('Match not found');
    this.outbox?.deleteByMatch(matchId);
    this.balls.set(matchId, []);
    this.innings.set(
      matchId,
      (this.innings.get(matchId) ?? []).map((i) => ({ ...i, status: 'not_started' })),
    );
    const updated: StoredMatchRecord = {
      ...match,
      status: 'scheduled',
      currentInnings: 1,
      targetRuns: null,
      resultSummary: null,
      currentCycle: match.currentCycle + 1,
      updatedAt: new Date(),
    };
    this.matches.set(matchId, updated);
    return updated;
  }

  async recordNextDeliveryAtomic(params: {
    readonly matchId: string;
    readonly seed?: string | undefined;
  }): Promise<StepTransactionResult> {
    const match = this.matches.get(params.matchId);
    if (!match) throw new Error('Match not found');
    if (match.status === 'completed' || match.status === 'abandoned') {
      throw new MatchCompletedError();
    }

    const inningsRows = this.innings.get(match.id) ?? [];
    const existingBalls = this.balls.get(match.id) ?? [];
    const board = reconstructMatchScoreboard(match, inningsRows, existingBalls);
    const active = board.innings.find((i) => i.inningsNumber === match.currentInnings);
    if (!active) throw new Error('Active innings missing');

    const nextSeq = board.lastSeq + 1;
    const rng = params.seed
      ? createSeededRng(`${params.seed}:${match.currentCycle}:${nextSeq}`)
      : createSeededRng(`deterministic:${match.currentCycle}:${nextSeq}`);

    const draft = generateNextDelivery(active, nextSeq, rng);
    const newBall: StoredBallRecord = {
      id: randomUUID(),
      matchId: match.id,
      inningsId: draft.inningsId,
      seq: draft.seq,
      overNumber: draft.overNumber,
      ballNumber: draft.ballNumber,
      runsBat: draft.runsBat,
      extras: draft.extras,
      extraType: draft.extraType,
      totalRuns: draft.totalRuns,
      isLegal: draft.isLegal,
      isWicket: draft.isWicket,
      wicketType: draft.wicketType,
      batter: draft.batter,
      nonStriker: draft.nonStriker,
      dismissedBatter: draft.dismissedBatter,
      bowler: draft.bowler,
      createdAt: new Date(),
    };

    const allBalls = [...existingBalls, newBall];
    const postBoard = reconstructMatchScoreboard(match, inningsRows, allBalls);
    const updatedInnings = postBoard.innings.find((i) => i.inningsNumber === draft.inningsNumber);
    if (!updatedInnings) throw new Error('Reconstruction failed');

    const first = postBoard.innings.find((i) => i.inningsNumber === 1);
    const lifecycle = evaluateLifecycleAfterDelivery({
      inningsNumber: draft.inningsNumber,
      updatedInnings,
      firstInningsRuns: first?.runs ?? null,
      targetRuns: match.targetRuns,
      maxWickets: match.maxWickets,
      oversPerInnings: match.oversPerInnings,
    });

    const nextInnings = inningsRows.map((i) =>
      i.id === draft.inningsId
        ? {
            ...i,
            status: lifecycle.inningsCompleted ? ('completed' as const) : ('in_progress' as const),
          }
        : i,
    );
    const nextMatch: StoredMatchRecord = {
      ...match,
      status: lifecycle.nextMatchStatus,
      currentInnings: lifecycle.nextCurrentInnings,
      targetRuns: lifecycle.nextTargetRuns,
      resultSummary: lifecycle.resultSummary,
      updatedAt: new Date(),
    };

    this.balls.set(match.id, allBalls);
    this.innings.set(match.id, nextInnings);
    this.matches.set(match.id, nextMatch);

    if (this.outbox) {
      this.outbox.enqueue(
        match.id,
        newBall.seq,
        'ball',
        toBallBroadcastEvent(newBall, {
          inningsNumber: draft.inningsNumber,
          matchSlug: match.slug,
        }),
      );
    }

    return {
      match: nextMatch,
      innings: nextInnings,
      balls: allBalls,
      newBall,
      transition:
        lifecycle.nextMatchStatus === 'completed'
          ? 'match_completed'
          : lifecycle.nextMatchStatus === 'innings_break'
            ? 'innings_break'
            : 'delivery',
    };
  }
}
