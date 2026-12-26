import { Prisma, type PrismaClient } from '@prisma/client';
import type {
  LeaderboardEntry,
  LeaderboardUpdateEvent,
  PredictionBucket,
  PredictionRecordResponse,
  PredictionResultEvent,
  PredictionStatus,
} from '@krikbuzz/shared';
import { AppError } from '../middleware/error-handler.js';
import { deriveGuestDisplayName, deriveGuestLeaderboardId } from './guest-identity.js';
import {
  computeOverSummary,
  fromPrismaBucket,
  rankLeaderboardEntries,
  scorePredictionBucket,
  toPrismaBucket,
  type PrismaPredictionBucketEnum,
  type RawLeaderboardAggregate,
} from './predictions.scoring.js';

export type PredictionParticipant =
  | { readonly userId: string; readonly guestTokenHash?: undefined }
  | {
      readonly userId?: undefined;
      readonly guestTokenHash: string;
      readonly guestDisplayName?: string;
    };

export interface SubmitPredictionInput {
  readonly userId?: string | undefined;
  readonly guestTokenHash?: string | undefined;
  readonly guestDisplayName?: string | undefined;
  readonly matchIdOrSlug: string;
  readonly innings: number;
  readonly over: number;
  readonly bucket: PredictionBucket;
}

export interface SubmitPredictionResult {
  readonly matchId: string;
  readonly prediction: PredictionRecordResponse;
  readonly totalPredictions: number;
}

export interface ClaimGuestPredictionsResult {
  readonly matchId: string;
  readonly claimedCount: number;
  readonly skippedConflictCount: number;
}

export interface OverScoringOutcome {
  readonly matchId: string;
  readonly innings: number;
  readonly over: number;
  readonly actualRuns: number;
  readonly winningBucket: PredictionBucket;
  readonly scoredCount: number;
  readonly resultEvent: PredictionResultEvent;
  readonly leaderboardEvent: LeaderboardUpdateEvent;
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

export interface PredictionsRepository {
  submitPredictionAtomic(input: SubmitPredictionInput): Promise<SubmitPredictionResult>;
  scoreCompletedOverAtomic(params: {
    readonly matchId: string;
    readonly innings: number;
    readonly over: number;
  }): Promise<OverScoringOutcome | null>;
  getUserPredictions(matchId: string, userId: string): Promise<PredictionRecordResponse[]>;
  getGuestPredictions(matchId: string, guestTokenHash: string): Promise<PredictionRecordResponse[]>;
  claimGuestPredictionsAtomic(params: {
    readonly matchIdOrSlug: string;
    readonly userId: string;
    readonly guestTokenHash: string;
  }): Promise<ClaimGuestPredictionsResult>;
  getMatchPredictionResults(matchId: string): Promise<OverPredictionResultSummary[]>;
  getLeaderboard(matchId: string): Promise<LeaderboardEntry[]>;
  findPendingOversForMatch(
    matchId: string,
  ): Promise<{ readonly innings: number; readonly over: number }[]>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mapPredictionRow(row: {
  id: string;
  matchId: string;
  innings: number;
  over: number;
  bucket: PrismaPredictionBucketEnum;
  status: PredictionStatus;
  actualRuns: number | null;
  pointsAwarded: number | null;
  createdAt: Date;
  scoredAt: Date | null;
}): PredictionRecordResponse {
  return {
    id: row.id,
    matchId: row.matchId,
    innings: row.innings,
    over: row.over,
    bucket: fromPrismaBucket(row.bucket),
    status: row.status,
    actualRuns: row.actualRuns,
    pointsAwarded: row.pointsAwarded,
    createdAt: row.createdAt.toISOString(),
    scoredAt: row.scoredAt ? row.scoredAt.toISOString() : null,
  };
}

/**
 * Computes leaderboard strictly from persisted scored predictions for BOTH
 * authenticated users and anonymous guests.
 * Never selects user email, passwordHash, raw guest tokens, or stored token hashes.
 */
async function buildLeaderboardWithClient(
  db: Prisma.TransactionClient | PrismaClient,
  matchId: string,
): Promise<LeaderboardEntry[]> {
  const scoredRows = await db.prediction.findMany({
    where: {
      matchId,
      status: { in: ['exact', 'adjacent', 'missed'] },
    },
    select: {
      userId: true,
      guestTokenHash: true,
      guestDisplayName: true,
      status: true,
      pointsAwarded: true,
      scoredAt: true,
      user: {
        select: {
          name: true,
        },
      },
    },
  });

  const byParticipant = new Map<
    string,
    {
      userId: string;
      displayName: string;
      totalPoints: number;
      correctPredictions: number;
      totalScored: number;
      lastScoreAt: Date | null;
    }
  >();

  for (const row of scoredRows) {
    let participantId: string;
    let displayName: string;

    if (row.userId) {
      participantId = row.userId;
      displayName = row.user?.name ?? 'Fan';
    } else if (row.guestTokenHash) {
      participantId = deriveGuestLeaderboardId(row.guestTokenHash);
      displayName = row.guestDisplayName ?? deriveGuestDisplayName(row.guestTokenHash);
    } else {
      continue;
    }

    const existing = byParticipant.get(participantId) ?? {
      userId: participantId,
      displayName,
      totalPoints: 0,
      correctPredictions: 0,
      totalScored: 0,
      lastScoreAt: null,
    };
    const pts = row.pointsAwarded ?? 0;
    existing.totalPoints += pts;
    existing.totalScored += 1;
    if (row.status === 'exact') {
      existing.correctPredictions += 1;
    }
    if (pts > 0 && row.scoredAt) {
      if (!existing.lastScoreAt || row.scoredAt > existing.lastScoreAt) {
        existing.lastScoreAt = row.scoredAt;
      }
    } else if (!existing.lastScoreAt && row.scoredAt) {
      existing.lastScoreAt = row.scoredAt;
    }
    byParticipant.set(participantId, existing);
  }

  const aggregates: RawLeaderboardAggregate[] = Array.from(byParticipant.values());
  return rankLeaderboardEntries(aggregates);
}

export class PrismaPredictionsRepository implements PredictionsRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private async findMatchRow(idOrSlug: string) {
    if (UUID_PATTERN.test(idOrSlug)) {
      return this.prisma.match.findUnique({ where: { id: idOrSlug } });
    }
    return this.prisma.match.findUnique({ where: { slug: idOrSlug } });
  }

  async submitPredictionAtomic(input: SubmitPredictionInput): Promise<SubmitPredictionResult> {
    if (!input.userId && !input.guestTokenHash) {
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Valid participant identity is required.');
    }
    if (input.userId && input.guestTokenHash) {
      throw new AppError(400, 'INVALID_PARTICIPANT', 'Prediction must have exactly one owner.');
    }

    const initialMatch = await this.findMatchRow(input.matchIdOrSlug);
    if (!initialMatch) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${input.matchIdOrSlug}' was not found.`);
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Row-level lock on `matches` serializes prediction submissions against
        // first-ball insertion across ALL API instances.
        await tx.$executeRaw`SELECT id FROM matches WHERE id = ${initialMatch.id}::uuid FOR UPDATE`;

        const match = await tx.match.findUnique({ where: { id: initialMatch.id } });
        if (!match) {
          throw new AppError(404, 'MATCH_NOT_FOUND', 'Match was not found.');
        }
        if (match.status === 'completed' || match.status === 'abandoned') {
          throw new AppError(
            409,
            'MATCH_COMPLETED',
            'Predictions are closed because the match has ended.',
          );
        }
        if (input.over < 1 || input.over > match.oversPerInnings) {
          throw new AppError(
            422,
            'INVALID_OVER',
            `Target over must be between 1 and ${match.oversPerInnings}.`,
          );
        }

        const inningsRow = await tx.innings.findUnique({
          where: {
            matchId_inningsNumber: {
              matchId: match.id,
              inningsNumber: input.innings,
            },
          },
        });
        if (!inningsRow) {
          throw new AppError(422, 'INVALID_INNINGS', `Innings ${input.innings} does not exist.`);
        }
        if (inningsRow.status === 'completed') {
          throw new AppError(
            409,
            'INNINGS_COMPLETED',
            `Innings ${input.innings} has already completed.`,
          );
        }

        // Strict server-side lock: reject once ANY delivery (including extras) of the
        // target over (zero-based overNumber = input.over - 1) has been committed.
        const firstBallOfTargetOver = await tx.ball.findFirst({
          where: {
            inningsId: inningsRow.id,
            overNumber: input.over - 1,
          },
          select: { id: true },
        });
        if (firstBallOfTargetOver) {
          throw new AppError(
            409,
            'OVER_LOCKED',
            `Predictions for innings ${input.innings}, over ${input.over} are locked because the over has already started.`,
          );
        }

        if (input.userId) {
          const existing = await tx.prediction.findUnique({
            where: {
              userId_matchId_innings_over: {
                userId: input.userId,
                matchId: match.id,
                innings: input.innings,
                over: input.over,
              },
            },
            select: { id: true },
          });
          if (existing) {
            throw new AppError(
              409,
              'DUPLICATE_PREDICTION',
              'You have already submitted a prediction for this over.',
            );
          }
        } else if (input.guestTokenHash) {
          const existing = await tx.prediction.findUnique({
            where: {
              guestTokenHash_matchId_innings_over: {
                guestTokenHash: input.guestTokenHash,
                matchId: match.id,
                innings: input.innings,
                over: input.over,
              },
            },
            select: { id: true },
          });
          if (existing) {
            throw new AppError(
              409,
              'DUPLICATE_PREDICTION',
              'You have already submitted a prediction for this over.',
            );
          }
        }

        const created = await tx.prediction.create({
          data: input.userId
            ? {
                userId: input.userId,
                guestTokenHash: null,
                guestDisplayName: null,
                matchId: match.id,
                innings: input.innings,
                over: input.over,
                bucket: toPrismaBucket(input.bucket),
                status: 'pending',
              }
            : {
                userId: null,
                guestTokenHash: input.guestTokenHash ?? null,
                guestDisplayName:
                  input.guestDisplayName ??
                  (input.guestTokenHash ? deriveGuestDisplayName(input.guestTokenHash) : null),
                matchId: match.id,
                innings: input.innings,
                over: input.over,
                bucket: toPrismaBucket(input.bucket),
                status: 'pending',
              },
        });

        const totalPredictions = await tx.prediction.count({
          where: {
            matchId: match.id,
            innings: input.innings,
            over: input.over,
          },
        });

        return {
          matchId: match.id,
          prediction: mapPredictionRow(created),
          totalPredictions,
        };
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new AppError(
          409,
          'DUPLICATE_PREDICTION',
          'You have already submitted a prediction for this over.',
        );
      }
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2003' &&
        (String((error.meta as { field_name?: unknown } | undefined)?.field_name ?? '').includes(
          'user_id',
        ) ||
          error.message.includes('predictions_user_id_fkey'))
      ) {
        throw new AppError(
          401,
          'SESSION_INVALID',
          'Your session is no longer valid. Please log in again to submit a prediction.',
        );
      }
      throw error;
    }
  }

  async scoreCompletedOverAtomic(params: {
    readonly matchId: string;
    readonly innings: number;
    readonly over: number;
  }): Promise<OverScoringOutcome | null> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM matches WHERE id = ${params.matchId}::uuid FOR UPDATE`;

      const inningsRow = await tx.innings.findUnique({
        where: {
          matchId_inningsNumber: {
            matchId: params.matchId,
            inningsNumber: params.innings,
          },
        },
        select: { id: true },
      });
      if (!inningsRow) return null;

      const overBalls = await tx.ball.findMany({
        where: {
          inningsId: inningsRow.id,
          overNumber: params.over - 1,
        },
        select: {
          overNumber: true,
          totalRuns: true,
          isLegal: true,
        },
      });

      const summary = computeOverSummary(overBalls, params.over);
      if (!summary.isComplete) {
        return null;
      }

      const pendingPredictions = await tx.prediction.findMany({
        where: {
          matchId: params.matchId,
          innings: params.innings,
          over: params.over,
          status: 'pending',
        },
      });

      if (pendingPredictions.length === 0) {
        return null;
      }

      const now = new Date();
      let scoredCount = 0;
      let winningBucket: PredictionBucket = '0-5';

      for (const pred of pendingPredictions) {
        const result = scorePredictionBucket(fromPrismaBucket(pred.bucket), summary.totalRuns);
        winningBucket = result.winningBucket;

        // Guarded update ensures exactly-once scoring even under concurrent workers.
        const updated = await tx.prediction.updateMany({
          where: { id: pred.id, status: 'pending' },
          data: {
            status: result.status,
            actualRuns: summary.totalRuns,
            pointsAwarded: result.points,
            scoredAt: now,
          },
        });
        scoredCount += updated.count;
      }

      if (scoredCount === 0) {
        return null;
      }

      const leaderboardEntries = await buildLeaderboardWithClient(tx, params.matchId);
      const timestamp = now.toISOString();
      const resultEvent: PredictionResultEvent = {
        type: 'prediction_result',
        matchId: params.matchId,
        innings: params.innings,
        over: params.over,
        actualRuns: summary.totalRuns,
        winningBucket,
        scoredCount,
        timestamp,
      };
      const leaderboardEvent: LeaderboardUpdateEvent = {
        type: 'leaderboard_update',
        matchId: params.matchId,
        innings: params.innings,
        over: params.over,
        entries: leaderboardEntries,
        timestamp,
      };

      const outboxSeq = params.innings * 1000 + params.over;
      await tx.outboxEvent.createMany({
        data: [
          {
            matchId: params.matchId,
            seq: outboxSeq,
            eventType: 'prediction_result',
            payload: resultEvent as Prisma.InputJsonValue,
            status: 'pending',
          },
          {
            matchId: params.matchId,
            seq: outboxSeq,
            eventType: 'leaderboard_update',
            payload: leaderboardEvent as Prisma.InputJsonValue,
            status: 'pending',
          },
        ],
        skipDuplicates: true,
      });

      return {
        matchId: params.matchId,
        innings: params.innings,
        over: params.over,
        actualRuns: summary.totalRuns,
        winningBucket,
        scoredCount,
        resultEvent,
        leaderboardEvent,
      };
    });
  }

  async getUserPredictions(matchId: string, userId: string): Promise<PredictionRecordResponse[]> {
    const rows = await this.prisma.prediction.findMany({
      where: { matchId, userId },
      orderBy: [{ innings: 'asc' }, { over: 'asc' }],
    });
    return rows.map(mapPredictionRow);
  }

  async getGuestPredictions(
    matchId: string,
    guestTokenHash: string,
  ): Promise<PredictionRecordResponse[]> {
    const rows = await this.prisma.prediction.findMany({
      where: { matchId, guestTokenHash },
      orderBy: [{ innings: 'asc' }, { over: 'asc' }],
    });
    return rows.map(mapPredictionRow);
  }

  async claimGuestPredictionsAtomic(params: {
    readonly matchIdOrSlug: string;
    readonly userId: string;
    readonly guestTokenHash: string;
  }): Promise<ClaimGuestPredictionsResult> {
    const initialMatch = await this.findMatchRow(params.matchIdOrSlug);
    if (!initialMatch) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${params.matchIdOrSlug}' was not found.`);
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM matches WHERE id = ${initialMatch.id}::uuid FOR UPDATE`;

      const [guestRows, userRows] = await Promise.all([
        tx.prediction.findMany({
          where: { matchId: initialMatch.id, guestTokenHash: params.guestTokenHash },
          select: { id: true, innings: true, over: true },
        }),
        tx.prediction.findMany({
          where: { matchId: initialMatch.id, userId: params.userId },
          select: { innings: true, over: true },
        }),
      ]);

      const existingKeys = new Set(userRows.map((r) => `${r.innings}:${r.over}`));
      let claimedCount = 0;
      let skippedConflictCount = 0;

      for (const row of guestRows) {
        const key = `${row.innings}:${row.over}`;
        if (existingKeys.has(key)) {
          skippedConflictCount += 1;
          continue;
        }
        await tx.prediction.update({
          where: { id: row.id },
          data: {
            userId: params.userId,
            guestTokenHash: null,
            guestDisplayName: null,
          },
        });
        existingKeys.add(key);
        claimedCount += 1;
      }

      return {
        matchId: initialMatch.id,
        claimedCount,
        skippedConflictCount,
      };
    });
  }

  async getMatchPredictionResults(matchId: string): Promise<OverPredictionResultSummary[]> {
    const rows = await this.prisma.prediction.findMany({
      where: { matchId, status: { in: ['exact', 'adjacent', 'missed'] } },
      select: { innings: true, over: true, actualRuns: true, status: true },
      orderBy: [{ innings: 'asc' }, { over: 'asc' }],
    });

    const grouped = new Map<string, OverPredictionResultSummary>();
    for (const row of rows) {
      const key = `${row.innings}:${row.over}`;
      const actualRuns = row.actualRuns ?? 0;
      const winningBucket = scorePredictionBucket('0-5', actualRuns).winningBucket;
      const current = grouped.get(key) ?? {
        innings: row.innings,
        over: row.over,
        actualRuns,
        winningBucket,
        totalPredictions: 0,
        exactCount: 0,
        adjacentCount: 0,
        missedCount: 0,
      };
      grouped.set(key, {
        ...current,
        totalPredictions: current.totalPredictions + 1,
        exactCount: current.exactCount + (row.status === 'exact' ? 1 : 0),
        adjacentCount: current.adjacentCount + (row.status === 'adjacent' ? 1 : 0),
        missedCount: current.missedCount + (row.status === 'missed' ? 1 : 0),
      });
    }

    return Array.from(grouped.values());
  }

  async getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
    return buildLeaderboardWithClient(this.prisma, matchId);
  }

  async findPendingOversForMatch(
    matchId: string,
  ): Promise<{ readonly innings: number; readonly over: number }[]> {
    const rows = await this.prisma.prediction.findMany({
      where: { matchId, status: 'pending' },
      distinct: ['innings', 'over'],
      select: { innings: true, over: true },
      orderBy: [{ innings: 'asc' }, { over: 'asc' }],
    });
    return rows;
  }
}
