import { AppError } from '../middleware/error-handler.js';
import { TERMINAL_MATCH_STATUSES } from './simulator.config.js';
import { reconstructMatchScoreboard } from './simulator.engine.js';
import { createLockOwnerId, type SimulatorLock } from './simulator.lock.js';
import {
  MatchCompletedError,
  SequenceConflictError,
  type SimulatorRepository,
} from './simulator.repository.js';
import type {
  ReconstructedMatchScoreboard,
  SimulationStepResult,
  StoredBallRecord,
} from './simulator.types.js';

export class SimulatorService {
  constructor(
    private readonly repo: SimulatorRepository,
    private readonly lock: SimulatorLock,
    private readonly ownerId: string = createLockOwnerId('sim'),
    private readonly onDeliveryCommitted?:
      ((deliveries: readonly StoredBallRecord[]) => void) | undefined,
  ) {}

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
      await this.lock.release(match.id, this.ownerId);
    }
  }
}
