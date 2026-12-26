import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { toBallBroadcastEvent } from '../realtime/realtime.bus.js';
import {
  DEMO_AWAY_TEAM,
  DEMO_HOME_TEAM,
  DEMO_MATCH_NAME,
  DEMO_MATCH_SLUG,
  DEMO_MAX_WICKETS,
  DEMO_OVERS_PER_INNINGS,
} from './simulator.config.js';
import {
  createSeededRng,
  evaluateLifecycleAfterDelivery,
  generateNextDelivery,
  reconstructMatchScoreboard,
} from './simulator.engine.js';
import type {
  BallExtraType,
  InningsStatus,
  MatchStatus,
  StoredBallRecord,
  StoredInningsRecord,
  StoredMatchRecord,
  WicketType,
} from './simulator.types.js';

export interface StepTransactionResult {
  readonly match: StoredMatchRecord;
  readonly innings: readonly StoredInningsRecord[];
  readonly balls: readonly StoredBallRecord[];
  readonly newBall: StoredBallRecord | null;
  readonly transition: 'delivery' | 'innings_break' | 'match_completed';
}

export interface FastCommitDeliveryParams {
  readonly matchId: string;
  readonly matchSlug: string | null;
  readonly expectedPrevSeq: number;
  readonly inningsId: string;
  readonly inningsNumber: number;
  readonly seq: number;
  readonly overNumber: number;
  readonly ballNumber: number;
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
  readonly nextInningsStatus: InningsStatus;
  readonly nextMatchStatus: MatchStatus;
  readonly nextCurrentInnings: number;
  readonly nextTargetRuns: number | null;
  readonly resultSummary: string | null;
}

export type FastCommitDeliveryResult =
  | { readonly status: 'committed'; readonly ball: StoredBallRecord; readonly outboxId?: string }
  | { readonly status: 'stale'; readonly actualLastSeq: number }
  | { readonly status: 'completed' }
  | { readonly status: 'not_found' };

export interface SimulatorRepository {
  ensureDemoMatch(): Promise<StoredMatchRecord>;
  listMatches(): Promise<StoredMatchRecord[]>;
  findMatchByIdOrSlug(idOrSlug: string): Promise<StoredMatchRecord | null>;
  getInnings(matchId: string): Promise<StoredInningsRecord[]>;
  getBalls(matchId: string, sinceSeq?: number): Promise<StoredBallRecord[]>;
  updateMatchStatus(matchId: string, status: MatchStatus): Promise<StoredMatchRecord>;
  resetMatch(matchId: string): Promise<StoredMatchRecord>;
  recordNextDeliveryAtomic(params: {
    readonly matchId: string;
    readonly seed?: string | undefined;
  }): Promise<StepTransactionResult>;
  commitDeliveryFastAtomic?(params: FastCommitDeliveryParams): Promise<FastCommitDeliveryResult>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class MatchCompletedError extends Error {
  constructor(message = 'Match has already ended; no further deliveries are allowed.') {
    super(message);
    this.name = 'MatchCompletedError';
  }
}

export class SequenceConflictError extends Error {
  constructor(message = 'Delivery sequence conflict; retry step.') {
    super(message);
    this.name = 'SequenceConflictError';
  }
}

function mapBall(row: {
  id: string;
  matchId: string;
  inningsId: string;
  seq: number;
  overNumber: number;
  ballNumber: number;
  runsBat: number;
  extras: number;
  extraType: BallExtraType;
  totalRuns: number;
  isLegal: boolean;
  isWicket: boolean;
  wicketType: WicketType | null;
  batter: string;
  nonStriker: string | null;
  dismissedBatter: string | null;
  bowler: string;
  createdAt: Date;
}): StoredBallRecord {
  return row;
}

export class PrismaSimulatorRepository implements SimulatorRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async ensureDemoMatch(): Promise<StoredMatchRecord> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.match.findUnique({ where: { slug: DEMO_MATCH_SLUG } });
      if (existing) return existing;

      return tx.match.create({
        data: {
          slug: DEMO_MATCH_SLUG,
          name: DEMO_MATCH_NAME,
          status: 'scheduled',
          homeTeam: DEMO_HOME_TEAM,
          awayTeam: DEMO_AWAY_TEAM,
          oversPerInnings: DEMO_OVERS_PER_INNINGS,
          maxWickets: DEMO_MAX_WICKETS,
          currentInnings: 1,
          currentCycle: 0,
          innings: {
            create: [
              { inningsNumber: 1, battingTeam: DEMO_AWAY_TEAM, status: 'not_started' },
              { inningsNumber: 2, battingTeam: DEMO_HOME_TEAM, status: 'not_started' },
            ],
          },
        },
      });
    });
  }

  async listMatches(): Promise<StoredMatchRecord[]> {
    return this.prisma.match.findMany({ orderBy: { createdAt: 'desc' } });
  }

  async findMatchByIdOrSlug(idOrSlug: string): Promise<StoredMatchRecord | null> {
    if (UUID_PATTERN.test(idOrSlug)) {
      return this.prisma.match.findUnique({ where: { id: idOrSlug } });
    }
    return this.prisma.match.findUnique({ where: { slug: idOrSlug } });
  }

  async getInnings(matchId: string): Promise<StoredInningsRecord[]> {
    return this.prisma.innings.findMany({
      where: { matchId },
      orderBy: { inningsNumber: 'asc' },
    });
  }

  async getBalls(matchId: string, sinceSeq = 0): Promise<StoredBallRecord[]> {
    const rows = await this.prisma.ball.findMany({
      where: { matchId, seq: { gt: sinceSeq } },
      orderBy: { seq: 'asc' },
    });
    return rows.map(mapBall);
  }

  async updateMatchStatus(matchId: string, status: MatchStatus): Promise<StoredMatchRecord> {
    return this.prisma.match.update({
      where: { id: matchId },
      data: { status },
    });
  }

  async resetMatch(matchId: string): Promise<StoredMatchRecord> {
    return this.prisma.$transaction(async (tx) => {
      await tx.outboxEvent.deleteMany({ where: { matchId } });
      await tx.prediction.deleteMany({ where: { matchId } });
      await tx.ball.deleteMany({ where: { matchId } });
      await tx.innings.updateMany({
        where: { matchId },
        data: { status: 'not_started' },
      });
      return tx.match.update({
        where: { id: matchId },
        data: {
          status: 'scheduled',
          currentInnings: 1,
          targetRuns: null,
          resultSummary: null,
          currentCycle: { increment: 1 },
        },
      });
    });
  }

  async recordNextDeliveryAtomic(params: {
    readonly matchId: string;
    readonly seed?: string | undefined;
  }): Promise<StepTransactionResult> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Serialize first-ball creation against concurrent prediction submissions
        // across all API instances using a transaction-scoped row lock.
        await tx.$executeRaw`SELECT id FROM matches WHERE id = ${params.matchId}::uuid FOR UPDATE`;

        const match = await tx.match.findUnique({ where: { id: params.matchId } });
        if (!match) {
          throw new Error(`Match ${params.matchId} not found.`);
        }

        if (match.status === 'completed' || match.status === 'abandoned') {
          throw new MatchCompletedError();
        }

        const inningsRows = await tx.innings.findMany({
          where: { matchId: match.id },
          orderBy: { inningsNumber: 'asc' },
        });
        const existingBalls = await tx.ball.findMany({
          where: { matchId: match.id },
          orderBy: { seq: 'asc' },
        });

        const board = reconstructMatchScoreboard(match, inningsRows, existingBalls);
        const activeInnings = board.innings.find((i) => i.inningsNumber === match.currentInnings);
        if (!activeInnings) {
          throw new Error(`Innings ${match.currentInnings} missing for match ${match.id}.`);
        }

        const nextSeq = board.lastSeq + 1;
        const rng = params.seed
          ? createSeededRng(`${params.seed}:${match.currentCycle}:${nextSeq}`)
          : Math.random;
        const draft = generateNextDelivery(activeInnings, nextSeq, rng);

        const createdBall = await tx.ball.create({
          data: {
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
          },
        });

        // Transactional outbox: persist the broadcast event inside the exact same
        // database transaction as the delivery so uncommitted events are never published.
        const outboxPayload = toBallBroadcastEvent(mapBall(createdBall), {
          inningsNumber: draft.inningsNumber,
          matchSlug: match.slug,
        });
        await tx.outboxEvent.create({
          data: {
            matchId: match.id,
            seq: createdBall.seq,
            eventType: 'ball',
            payload: outboxPayload as Prisma.InputJsonValue,
            status: 'pending',
          },
        });

        const allBalls = [...existingBalls, createdBall];
        const postBoard = reconstructMatchScoreboard(match, inningsRows, allBalls);
        const updatedInnings = postBoard.innings.find(
          (i) => i.inningsNumber === draft.inningsNumber,
        );
        if (!updatedInnings) {
          throw new Error('Failed to reconstruct post-delivery innings state.');
        }

        const firstInnings = postBoard.innings.find((i) => i.inningsNumber === 1);
        const lifecycle = evaluateLifecycleAfterDelivery({
          inningsNumber: draft.inningsNumber,
          updatedInnings,
          firstInningsRuns: firstInnings?.runs ?? null,
          targetRuns: match.targetRuns,
          maxWickets: match.maxWickets,
          oversPerInnings: match.oversPerInnings,
        });

        const nextInningsStatus: InningsStatus = lifecycle.inningsCompleted
          ? 'completed'
          : 'in_progress';

        await tx.innings.update({
          where: { id: draft.inningsId },
          data: { status: nextInningsStatus },
        });

        const updatedMatch = await tx.match.update({
          where: { id: match.id },
          data: {
            status: lifecycle.nextMatchStatus,
            currentInnings: lifecycle.nextCurrentInnings,
            targetRuns: lifecycle.nextTargetRuns,
            resultSummary: lifecycle.resultSummary,
          },
        });

        const refreshedInnings = await tx.innings.findMany({
          where: { matchId: match.id },
          orderBy: { inningsNumber: 'asc' },
        });

        const transition: StepTransactionResult['transition'] =
          lifecycle.nextMatchStatus === 'completed'
            ? 'match_completed'
            : lifecycle.nextMatchStatus === 'innings_break'
              ? 'innings_break'
              : 'delivery';

        return {
          match: updatedMatch,
          innings: refreshedInnings,
          balls: allBalls.map(mapBall),
          newBall: mapBall(createdBall),
          transition,
        };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new SequenceConflictError();
      }
      throw error;
    }
  }

  /**
   * Single round-trip atomic delivery commit using PostgreSQL data-modifying CTEs.
   * Acquires the exact same `FOR UPDATE` row lock on `matches` used by prediction
   * locking, verifies `MAX(seq) = expectedPrevSeq` under the lock, and atomically
   * inserts `balls` + `outbox_events` and updates `innings` + `matches` in one
   * implicit transaction (eliminating ~13 cross-region round-trips per tick).
   */
  async commitDeliveryFastAtomic(
    params: FastCommitDeliveryParams,
  ): Promise<FastCommitDeliveryResult> {
    const ballId = randomUUID();
    const outboxId = randomUUID();
    const provisionalCreatedAt = new Date();
    const provisionalBall: StoredBallRecord = {
      id: ballId,
      matchId: params.matchId,
      inningsId: params.inningsId,
      seq: params.seq,
      overNumber: params.overNumber,
      ballNumber: params.ballNumber,
      runsBat: params.runsBat,
      extras: params.extras,
      extraType: params.extraType,
      totalRuns: params.totalRuns,
      isLegal: params.isLegal,
      isWicket: params.isWicket,
      wicketType: params.wicketType,
      batter: params.batter,
      nonStriker: params.nonStriker,
      dismissedBatter: params.dismissedBatter,
      bowler: params.bowler,
      createdAt: provisionalCreatedAt,
    };
    const outboxPayload = toBallBroadcastEvent(provisionalBall, {
      inningsNumber: params.inningsNumber,
      matchSlug: params.matchSlug,
    });
    const payloadJson = JSON.stringify(outboxPayload);

    try {
      const rows = await this.prisma.$queryRaw<
        {
          ball: {
            id: string;
            matchId: string;
            inningsId: string;
            seq: number;
            overNumber: number;
            ballNumber: number;
            runsBat: number;
            extras: number;
            extraType: BallExtraType;
            totalRuns: number;
            isLegal: boolean;
            isWicket: boolean;
            wicketType: WicketType | null;
            batter: string;
            nonStriker: string | null;
            dismissedBatter: string | null;
            bowler: string;
            createdAt: string;
          } | null;
          match_status: MatchStatus | null;
          actual_last_seq: number;
        }[]
      >`
        WITH locked_match AS (
          SELECT id, status
          FROM "public"."matches"
          WHERE id = ${params.matchId}::uuid
          FOR UPDATE
        ),
        max_seq AS (
          SELECT COALESCE(MAX(seq), 0)::int AS last_seq
          FROM "public"."balls"
          WHERE match_id = ${params.matchId}::uuid
        ),
        guard AS (
          SELECT lm.id
          FROM locked_match lm
          CROSS JOIN max_seq ms
          WHERE lm.status NOT IN ('completed'::"MatchStatus", 'abandoned'::"MatchStatus")
            AND ms.last_seq = ${params.expectedPrevSeq}
        ),
        ins_ball AS (
          INSERT INTO "public"."balls" (
            id, match_id, innings_id, seq, over_number, ball_number,
            runs_bat, extras, extra_type, total_runs, is_legal, is_wicket,
            wicket_type, batter, non_striker, dismissed_batter, bowler, created_at
          )
          SELECT
            ${ballId}::uuid, g.id, ${params.inningsId}::uuid, ${params.seq}, ${params.overNumber}, ${params.ballNumber},
            ${params.runsBat}, ${params.extras}, ${params.extraType}::"ExtraType", ${params.totalRuns}, ${params.isLegal}, ${params.isWicket},
            ${params.wicketType}::"WicketType", ${params.batter}, ${params.nonStriker}, ${params.dismissedBatter}, ${params.bowler}, NOW()
          FROM guard g
          RETURNING *
        ),
        ins_outbox AS (
          INSERT INTO "public"."outbox_events" (
            id, match_id, seq, event_type, payload, status, attempts, next_attempt_at, created_at
          )
          SELECT
            ${outboxId}::uuid,
            ib.match_id,
            ib.seq,
            'ball',
            jsonb_set(
              ${payloadJson}::jsonb,
              '{timestamp}',
              to_jsonb(to_char(ib.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
            ),
            'pending'::"OutboxStatus",
            0,
            NOW(),
            NOW()
          FROM ins_ball ib
          RETURNING id
        ),
        upd_innings AS (
          UPDATE "public"."innings"
          SET status = ${params.nextInningsStatus}::"InningsStatus"
          WHERE id = ${params.inningsId}::uuid
            AND EXISTS (SELECT 1 FROM ins_ball)
        ),
        upd_match AS (
          UPDATE "public"."matches"
          SET status = ${params.nextMatchStatus}::"MatchStatus",
              current_innings = ${params.nextCurrentInnings},
              target_runs = ${params.nextTargetRuns},
              result_summary = ${params.resultSummary},
              updated_at = NOW()
          WHERE id = ${params.matchId}::uuid
            AND EXISTS (SELECT 1 FROM ins_ball)
        )
        SELECT
          (
            SELECT json_build_object(
              'id', ib.id,
              'matchId', ib.match_id,
              'inningsId', ib.innings_id,
              'seq', ib.seq,
              'overNumber', ib.over_number,
              'ballNumber', ib.ball_number,
              'runsBat', ib.runs_bat,
              'extras', ib.extras,
              'extraType', ib.extra_type,
              'totalRuns', ib.total_runs,
              'isLegal', ib.is_legal,
              'isWicket', ib.is_wicket,
              'wicketType', ib.wicket_type,
              'batter', ib.batter,
              'nonStriker', ib.non_striker,
              'dismissedBatter', ib.dismissed_batter,
              'bowler', ib.bowler,
              'createdAt', to_char(ib.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            )
            FROM ins_ball ib
          ) AS ball,
          (SELECT lm.status FROM locked_match lm) AS match_status,
          (SELECT ms.last_seq FROM max_seq ms) AS actual_last_seq;
      `;

      const row = rows[0];
      if (!row || row.match_status === null) {
        return { status: 'not_found' };
      }
      if (!row.ball) {
        if (row.match_status === 'completed' || row.match_status === 'abandoned') {
          return { status: 'completed' };
        }
        return { status: 'stale', actualLastSeq: row.actual_last_seq };
      }
      return {
        status: 'committed',
        outboxId,
        ball: {
          ...row.ball,
          createdAt: new Date(row.ball.createdAt),
        },
      };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new SequenceConflictError();
      }
      throw error;
    }
  }
}
