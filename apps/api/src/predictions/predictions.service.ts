import type {
  LeaderboardResponse,
  PredictionRecordResponse,
  PredictionUpdateEvent,
  SubmitPredictionRequest,
} from '@krikbuzz/shared';
import { AppError } from '../middleware/error-handler.js';
import type { RealtimeEventBus } from '../realtime/realtime.bus.js';
import type { SimulatorRepository } from '../simulator/simulator.repository.js';
import type {
  OverPredictionResultSummary,
  OverScoringOutcome,
  PredictionsRepository,
  SubmitPredictionResult,
} from './predictions.repository.js';
import { calculateAccuracyPercent, computeOverSummary } from './predictions.scoring.js';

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

export class PredictionsService {
  constructor(
    private readonly predictionsRepo: PredictionsRepository,
    private readonly simulatorRepo: SimulatorRepository,
    private readonly eventBus?: RealtimeEventBus,
    private readonly onScoringCommitted?: () => void,
  ) {}

  async submitPrediction(
    userId: string,
    matchIdOrSlug: string,
    input: SubmitPredictionRequest,
  ): Promise<SubmitPredictionResult> {
    const result = await this.predictionsRepo.submitPredictionAtomic({
      userId,
      matchIdOrSlug,
      innings: input.innings,
      over: input.over,
      bucket: input.bucket,
    });

    // Broadcast safe aggregate update strictly AFTER the PostgreSQL transaction commits.
    if (this.eventBus?.publishEvent) {
      const event: PredictionUpdateEvent = {
        type: 'prediction_update',
        matchId: result.matchId,
        innings: input.innings,
        over: input.over,
        totalPredictions: result.totalPredictions,
        timestamp: new Date().toISOString(),
      };
      void this.eventBus.publishEvent(result.matchId, event).catch(() => undefined);
    }

    return result;
  }

  async scoreCompletedOver(params: {
    readonly matchId: string;
    readonly innings: number;
    readonly over: number;
  }): Promise<OverScoringOutcome | null> {
    const outcome = await this.predictionsRepo.scoreCompletedOverAtomic(params);
    if (outcome && this.onScoringCommitted) {
      this.onScoringCommitted();
    }
    return outcome;
  }

  /**
   * Scans pending prediction overs for a match and scores any that are now complete.
   * Safe to invoke after every delivery commit and during API startup recovery.
   */
  async scorePendingCompletedOvers(matchId: string): Promise<OverScoringOutcome[]> {
    const pendingOvers = await this.predictionsRepo.findPendingOversForMatch(matchId);
    const outcomes: OverScoringOutcome[] = [];
    for (const target of pendingOvers) {
      const scored = await this.scoreCompletedOver({
        matchId,
        innings: target.innings,
        over: target.over,
      });
      if (scored) {
        outcomes.push(scored);
      }
    }
    return outcomes;
  }

  async getUserPredictionsWithStats(
    matchIdOrSlug: string,
    userId: string,
  ): Promise<{
    readonly matchId: string;
    readonly predictions: PredictionRecordResponse[];
    readonly stats: UserPredictionStats;
  }> {
    const match = await this.simulatorRepo.findMatchByIdOrSlug(matchIdOrSlug);
    if (!match) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchIdOrSlug}' was not found.`);
    }
    const predictions = await this.predictionsRepo.getUserPredictions(match.id, userId);

    let totalScored = 0;
    let pendingCount = 0;
    let exactCount = 0;
    let adjacentCount = 0;
    let missedCount = 0;
    let totalPoints = 0;

    for (const p of predictions) {
      if (p.status === 'pending') {
        pendingCount += 1;
        continue;
      }
      totalScored += 1;
      totalPoints += p.pointsAwarded ?? 0;
      if (p.status === 'exact') exactCount += 1;
      else if (p.status === 'adjacent') adjacentCount += 1;
      else if (p.status === 'missed') missedCount += 1;
    }

    return {
      matchId: match.id,
      predictions,
      stats: {
        totalSubmitted: predictions.length,
        totalScored,
        pendingCount,
        exactCount,
        adjacentCount,
        missedCount,
        totalPoints,
        accuracyPercent: calculateAccuracyPercent(exactCount, totalScored),
      },
    };
  }

  async getMatchResultsAndContext(matchIdOrSlug: string): Promise<{
    readonly matchId: string;
    readonly matchStatus: string;
    readonly currentInnings: number;
    readonly currentOver: number;
    readonly targetOver: number | null;
    readonly targetOverLocked: boolean;
    readonly oversPerInnings: number;
    readonly results: OverPredictionResultSummary[];
  }> {
    const match = await this.simulatorRepo.findMatchByIdOrSlug(matchIdOrSlug);
    if (!match) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchIdOrSlug}' was not found.`);
    }

    const [inningsRows, balls, results] = await Promise.all([
      this.simulatorRepo.getInnings(match.id),
      this.simulatorRepo.getBalls(match.id, 0),
      this.predictionsRepo.getMatchPredictionResults(match.id),
    ]);

    const activeInnings = inningsRows.find((i) => i.inningsNumber === match.currentInnings);
    const inningsBalls = activeInnings ? balls.filter((b) => b.inningsId === activeInnings.id) : [];

    // Find the first unstarted over in the current innings (server-authoritative target).
    let currentOver = 0;
    let targetOver: number | null = null;
    let targetOverLocked = true;

    if (
      match.status !== 'completed' &&
      match.status !== 'abandoned' &&
      activeInnings &&
      activeInnings.status !== 'completed'
    ) {
      for (let over = 1; over <= match.oversPerInnings; over += 1) {
        const summary = computeOverSummary(inningsBalls, over);
        if (summary.hasStarted && !summary.isComplete) {
          currentOver = over;
          continue;
        }
        if (summary.isComplete) {
          currentOver = over;
          continue;
        }
        targetOver = over;
        targetOverLocked = false;
        break;
      }
    }

    return {
      matchId: match.id,
      matchStatus: match.status,
      currentInnings: match.currentInnings,
      currentOver,
      targetOver,
      targetOverLocked,
      oversPerInnings: match.oversPerInnings,
      results,
    };
  }

  async getLeaderboard(matchIdOrSlug: string): Promise<LeaderboardResponse> {
    const match = await this.simulatorRepo.findMatchByIdOrSlug(matchIdOrSlug);
    if (!match) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchIdOrSlug}' was not found.`);
    }
    const entries = await this.predictionsRepo.getLeaderboard(match.id);
    return {
      matchId: match.id,
      entries,
      updatedAt: new Date().toISOString(),
    };
  }
}
