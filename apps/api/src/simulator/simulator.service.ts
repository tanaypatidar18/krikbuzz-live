import { AppError } from '../middleware/error-handler.js';
import { TERMINAL_MATCH_STATUSES } from './simulator.config.js';
import {
  evaluateLifecycleAfterDelivery,
  generateNextDelivery,
  reconstructMatchScoreboard,
} from './simulator.engine.js';
import { createLockOwnerId, type SimulatorLock } from './simulator.lock.js';
import {
  MatchCompletedError,
  SequenceConflictError,
  type SimulatorRepository,
} from './simulator.repository.js';
import type {
  InningsStatus,
  ReconstructedMatchScoreboard,
  SimulationStepResult,
  StoredBallRecord,
  StoredInningsRecord,
  StoredMatchRecord,
} from './simulator.types.js';

interface CachedMatchSnapshot {
  match: StoredMatchRecord;
  innings: StoredInningsRecord[];
  balls: StoredBallRecord[];
}

export interface DeliveryCommittedMeta {
  readonly outboxId?: string | undefined;
  readonly matchSlug?: string | null | undefined;
  readonly inningsNumber?: number | undefined;
}

export class SimulatorService {
  private readonly snapshots = new Map<string, CachedMatchSnapshot>();

  constructor(
    private readonly repo: SimulatorRepository,
    private readonly lock: SimulatorLock,
    private readonly ownerId: string = createLockOwnerId('sim'),
    private readonly onDeliveryCommitted?:
      ((deliveries: readonly StoredBallRecord[], meta?: DeliveryCommittedMeta) => void) | undefined,
  ) {}

  private invalidateSnapshot(matchId: string): void {
    this.snapshots.delete(matchId);
  }

  private async loadSnapshot(idOrSlug: string): Promise<CachedMatchSnapshot | null> {
    const match = await this.repo.findMatchByIdOrSlug(idOrSlug);
    if (!match) return null;
    const [innings, balls] = await Promise.all([
      this.repo.getInnings(match.id),
      this.repo.getBalls(match.id, 0),
    ]);
    const snap: CachedMatchSnapshot = { match, innings, balls };
    this.snapshots.set(match.id, snap);
    return snap;
  }

  /**
   * Low-latency scheduled tick for the always-live demo match.
   * Uses a single PostgreSQL atomic CTE round-trip validated by `FOR UPDATE` +
   * `MAX(seq) = expectedPrevSeq`. Falls back to reloading authoritative DB state
   * on cold start, stale cache, or sequence conflict, and falls back to
   * `stepMatch` when the repository does not expose `commitDeliveryFastAtomic`.
   */
  async stepScheduledTick(matchId: string): Promise<{
    readonly transition: SimulationStepResult['transition'];
    readonly deliveries: readonly StoredBallRecord[];
  }> {
    if (!this.repo.commitDeliveryFastAtomic) {
      const result = await this.stepMatch(matchId, { count: 1 });
      return { transition: result.transition, deliveries: result.deliveries };
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const snap = this.snapshots.get(matchId) ?? (await this.loadSnapshot(matchId));
      if (!snap) {
        throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' was not found.`);
      }
      if (snap.match.mode === 'real') {
        throw new AppError(
          403,
          'SIMULATOR_FORBIDDEN_ON_REAL_MATCH',
          'Simulated deliveries are strictly forbidden on real provider-backed matches.',
        );
      }
      if (TERMINAL_MATCH_STATUSES.has(snap.match.status)) {
        return { transition: 'match_completed', deliveries: [] };
      }

      const board = reconstructMatchScoreboard(snap.match, snap.innings, snap.balls);
      const activeInnings = board.innings.find((i) => i.inningsNumber === snap.match.currentInnings);
      if (!activeInnings) {
        this.invalidateSnapshot(matchId);
        continue;
      }

      const expectedPrevSeq = board.lastSeq;
      const nextSeq = expectedPrevSeq + 1;
      const draft = generateNextDelivery(activeInnings, nextSeq, Math.random);

      const provisionalBall: StoredBallRecord = {
        id: 'pending',
        matchId: snap.match.id,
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

      const postBoard = reconstructMatchScoreboard(snap.match, snap.innings, [
        ...snap.balls,
        provisionalBall,
      ]);
      const updatedInnings = postBoard.innings.find(
        (i) => i.inningsNumber === draft.inningsNumber,
      );
      if (!updatedInnings) {
        this.invalidateSnapshot(matchId);
        continue;
      }
      const firstInnings = postBoard.innings.find((i) => i.inningsNumber === 1);
      const lifecycle = evaluateLifecycleAfterDelivery({
        inningsNumber: draft.inningsNumber,
        updatedInnings,
        firstInningsRuns: firstInnings?.runs ?? null,
        targetRuns: snap.match.targetRuns,
        maxWickets: snap.match.maxWickets,
        oversPerInnings: snap.match.oversPerInnings,
      });
      const nextInningsStatus: InningsStatus = lifecycle.inningsCompleted
        ? 'completed'
        : 'in_progress';

      let commitResult;
      try {
        commitResult = await this.repo.commitDeliveryFastAtomic({
          matchId: snap.match.id,
          matchSlug: snap.match.slug,
          expectedPrevSeq,
          inningsId: draft.inningsId,
          inningsNumber: draft.inningsNumber,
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
          nextInningsStatus,
          nextMatchStatus: lifecycle.nextMatchStatus,
          nextCurrentInnings: lifecycle.nextCurrentInnings,
          nextTargetRuns: lifecycle.nextTargetRuns,
          resultSummary: lifecycle.resultSummary,
        });
      } catch (error) {
        if (error instanceof SequenceConflictError && attempt === 0) {
          this.invalidateSnapshot(matchId);
          continue;
        }
        throw error;
      }

      if (commitResult.status === 'not_found') {
        this.invalidateSnapshot(snap.match.id);
        throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' was not found.`);
      }
      if (commitResult.status === 'completed') {
        snap.match = { ...snap.match, status: 'completed' };
        return { transition: 'match_completed', deliveries: [] };
      }
      if (commitResult.status === 'stale') {
        this.invalidateSnapshot(snap.match.id);
        continue;
      }

      // Advance cached snapshot strictly AFTER PostgreSQL commits.
      snap.balls = [...snap.balls, commitResult.ball];
      snap.innings = snap.innings.map((inn) =>
        inn.id === draft.inningsId ? { ...inn, status: nextInningsStatus } : inn,
      );
      snap.match = {
        ...snap.match,
        status: lifecycle.nextMatchStatus,
        currentInnings: lifecycle.nextCurrentInnings,
        targetRuns: lifecycle.nextTargetRuns,
        resultSummary: lifecycle.resultSummary,
        updatedAt: commitResult.ball.createdAt,
      };

      this.onDeliveryCommitted?.([commitResult.ball], {
        outboxId: commitResult.outboxId,
        matchSlug: snap.match.slug,
        inningsNumber: draft.inningsNumber,
      });

      const transition: SimulationStepResult['transition'] =
        lifecycle.nextMatchStatus === 'completed'
          ? 'match_completed'
          : lifecycle.nextMatchStatus === 'innings_break'
            ? 'innings_break'
            : 'delivery';

      return { transition, deliveries: [commitResult.ball] };
    }

    throw new AppError(409, 'SEQUENCE_CONFLICT', 'Delivery sequence conflict; retry step.');
  }

  async ensureDemoMatch(): Promise<ReconstructedMatchScoreboard> {
    const match = await this.repo.ensureDemoMatch();
    const [innings, balls] = await Promise.all([
      this.repo.getInnings(match.id),
      this.repo.getBalls(match.id, 0),
    ]);
    return reconstructMatchScoreboard(match, innings, balls);
  }

  async listMatches(): Promise<ReconstructedMatchScoreboard[]> {
    const matches = await this.repo.listMatches();
    const boards: ReconstructedMatchScoreboard[] = [];
    for (const match of matches) {
      const [innings, balls] = await Promise.all([
        this.repo.getInnings(match.id),
        this.repo.getBalls(match.id, 0),
      ]);
      boards.push(reconstructMatchScoreboard(match, innings, balls));
    }
    return boards;
  }

  async getMatchScoreboard(idOrSlug: string): Promise<ReconstructedMatchScoreboard> {
    const match = await this.repo.findMatchByIdOrSlug(idOrSlug);
    if (!match) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${idOrSlug}' was not found.`);
    }
    const [innings, balls] = await Promise.all([
      this.repo.getInnings(match.id),
      this.repo.getBalls(match.id, 0),
    ]);
    return reconstructMatchScoreboard(match, innings, balls);
  }

  async getBallsSince(idOrSlug: string, sinceSeq: number): Promise<StoredBallRecord[]> {
    const match = await this.repo.findMatchByIdOrSlug(idOrSlug);
    if (!match) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${idOrSlug}' was not found.`);
    }
    return this.repo.getBalls(match.id, sinceSeq);
  }

  async stepMatch(
    idOrSlug: string,
    options: { readonly count?: number | undefined; readonly seed?: string | undefined } = {},
  ): Promise<SimulationStepResult> {
    const match = await this.repo.findMatchByIdOrSlug(idOrSlug);
    if (!match) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${idOrSlug}' was not found.`);
    }

    if (match.mode === 'real') {
      throw new AppError(
        403,
        'SIMULATOR_FORBIDDEN_ON_REAL_MATCH',
        'Simulated deliveries are strictly forbidden on real provider-backed matches.',
      );
    }

    if (TERMINAL_MATCH_STATUSES.has(match.status)) {
      throw new AppError(
        409,
        'MATCH_COMPLETED',
        'Match has already ended; no further deliveries are allowed.',
      );
    }

    const acquired = await this.lock.acquire(match.id, this.ownerId);
    if (!acquired) {
      throw new AppError(
        409,
        'SIMULATION_BUSY',
        'Another simulation worker currently holds the lock for this match.',
      );
    }

    const count = options.count ?? 1;
    const deliveries: StoredBallRecord[] = [];
    let lastTransition: SimulationStepResult['transition'] = 'delivery';
    let lastBoard: ReconstructedMatchScoreboard | null = null;

    try {
      for (let i = 0; i < count; i += 1) {
        const result = await this.repo.recordNextDeliveryAtomic({
          matchId: match.id,
          seed: options.seed,
        });
        if (result.newBall) {
          deliveries.push(result.newBall);
          this.onDeliveryCommitted?.([result.newBall]);
        }
        lastTransition = result.transition;
        lastBoard = reconstructMatchScoreboard(result.match, result.innings, result.balls);

        if (result.transition === 'match_completed') {
          break;
        }
      }
    } catch (error) {
      if (error instanceof MatchCompletedError) {
        throw new AppError(409, 'MATCH_COMPLETED', error.message);
      }
      if (error instanceof SequenceConflictError) {
        throw new AppError(409, 'SEQUENCE_CONFLICT', error.message);
      }
      throw error;
    } finally {
      this.invalidateSnapshot(match.id);
      await this.lock.release(match.id, this.ownerId);
    }

    const finalBoard = lastBoard ?? (await this.getMatchScoreboard(match.id));
    return {
      match: finalBoard,
      deliveries,
      transition: lastTransition,
    };
  }

  async pauseMatch(idOrSlug: string): Promise<ReconstructedMatchScoreboard> {
    const match = await this.repo.findMatchByIdOrSlug(idOrSlug);
    if (!match) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${idOrSlug}' was not found.`);
    }
    if (TERMINAL_MATCH_STATUSES.has(match.status)) {
      throw new AppError(409, 'MATCH_COMPLETED', 'Cannot pause a completed or abandoned match.');
    }
    await this.repo.updateMatchStatus(match.id, 'paused');
    this.invalidateSnapshot(match.id);
    return this.getMatchScoreboard(match.id);
  }

  async resetMatch(idOrSlug: string, confirmReset: boolean): Promise<ReconstructedMatchScoreboard> {
    if (!confirmReset) {
      throw new AppError(
        400,
        'RESET_CONFIRMATION_REQUIRED',
        'Set confirmReset: true to explicitly reset a match and start a new cycle.',
      );
    }
    const match = await this.repo.findMatchByIdOrSlug(idOrSlug);
    if (!match) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${idOrSlug}' was not found.`);
    }
    const acquired = await this.lock.acquire(match.id, this.ownerId);
    if (!acquired) {
      throw new AppError(409, 'SIMULATION_BUSY', 'Match is currently locked by another worker.');
    }
    try {
      await this.repo.resetMatch(match.id);
      return this.getMatchScoreboard(match.id);
    } finally {
      this.invalidateSnapshot(match.id);
      await this.lock.release(match.id, this.ownerId);
    }
  }
}
