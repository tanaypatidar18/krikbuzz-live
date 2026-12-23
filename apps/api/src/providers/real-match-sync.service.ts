import type { PrismaClient } from '@prisma/client';
import type { BallBroadcastEvent, DataFreshnessStatus } from '@krikbuzz/shared';
import type { RealtimeEventBus } from '../realtime/realtime.bus.js';
import {
  computeFreshnessStatus,
  type CricketDataProvider,
  type ProviderDelivery,
  type ProviderMatchSummary,
} from './cricket-provider.types.js';

export interface SyncBallResult {
  readonly inserted: number;
  readonly corrected: number;
  readonly skippedDuplicates: number;
}

/**
 * Reliable, deduplicated synchronization engine bridging an external `CricketDataProvider`
 * to PostgreSQL (`mode = 'real'`).
 *
 * Guarantees:
 * - Real matches are NEVER modified by the local cricket simulator.
 * - Deduplicates deliveries by `(matchId, sourceEventId)`.
 * - Updates corrected deliveries IN PLACE (`isCorrected = true`) instead of appending duplicates.
 * - Never broadcasts uncommitted data to Redis/WebSockets.
 * - Tracks honest `freshnessStatus` and `lastSyncedAt`.
 */
export class RealMatchSyncService {
  private timer: NodeJS.Timeout | null = null;
  private syncing = false;
  private lastGlobalError: string | null = null;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly provider: CricketDataProvider,
    private readonly eventBus?: RealtimeEventBus,
    private readonly pollIntervalMs = 15_000,
  ) {}

  get status() {
    return {
      ...this.provider.getCapabilities(),
      lastError: this.lastGlobalError,
      pollIntervalMs: this.pollIntervalMs,
    };
  }

  start(): void {
    if (this.timer || !this.provider.getCapabilities().configured) return;
    this.timer = setInterval(() => {
      void this.syncLiveMatches();
    }, this.pollIntervalMs);
    this.timer.unref?.();
    void this.syncLiveMatches();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async upsertMatchSummary(summary: ProviderMatchSummary): Promise<{ id: string }> {
    const syncedAt = new Date();
    const providerUpdatedAt = summary.providerUpdatedAt
      ? new Date(summary.providerUpdatedAt)
      : null;
    const startingAt = summary.startingAt ? new Date(summary.startingAt) : null;
    const freshness: DataFreshnessStatus = computeFreshnessStatus({
      matchStatus: summary.status,
      providerUpdatedAt,
      lastSyncedAt: syncedAt,
    });

    const match = await this.prisma.match.upsert({
      where: {
        provider_providerMatchId: {
          provider: summary.provider,
          providerMatchId: summary.providerMatchId,
        },
      },
      create: {
        mode: 'real',
        provider: summary.provider,
        providerMatchId: summary.providerMatchId,
        format: summary.format,
        category: summary.category,
        seriesId: summary.seriesId,
        seriesName: summary.seriesName,
        venue: summary.venue,
        tossSummary: summary.tossSummary,
        freshnessStatus: freshness,
        providerUpdatedAt,
        lastSyncedAt: syncedAt,
        startingAt,
        name: summary.name.slice(0, 140),
        status: summary.status,
        homeTeam: summary.homeTeam.name.slice(0, 80),
        awayTeam: summary.awayTeam.name.slice(0, 80),
        oversPerInnings: summary.format === 'ODI' ? 50 : summary.format === 'TEST' ? 90 : 20,
        targetRuns: summary.targetRuns,
        resultSummary: summary.resultSummary?.slice(0, 240) ?? null,
        currentInnings: summary.currentInnings,
      },
      update: {
        mode: 'real',
        format: summary.format,
        category: summary.category,
        seriesId: summary.seriesId,
        seriesName: summary.seriesName,
        venue: summary.venue,
        tossSummary: summary.tossSummary,
        freshnessStatus: freshness,
        providerUpdatedAt,
        lastSyncedAt: syncedAt,
        startingAt,
        name: summary.name.slice(0, 140),
        status: summary.status,
        homeTeam: summary.homeTeam.name.slice(0, 80),
        awayTeam: summary.awayTeam.name.slice(0, 80),
        targetRuns: summary.targetRuns,
        resultSummary: summary.resultSummary?.slice(0, 240) ?? null,
        currentInnings: summary.currentInnings,
      },
      select: { id: true },
    });

    for (const inn of summary.innings) {
      await this.prisma.innings.upsert({
        where: {
          matchId_inningsNumber: {
            matchId: match.id,
            inningsNumber: inn.inningsNumber,
          },
        },
        create: {
          matchId: match.id,
          inningsNumber: inn.inningsNumber,
          battingTeam: inn.teamName.slice(0, 80),
          status:
            summary.status === 'completed' || inn.inningsNumber < summary.currentInnings
              ? 'completed'
              : 'in_progress',
        },
        update: {
          battingTeam: inn.teamName.slice(0, 80),
          status:
            summary.status === 'completed' || inn.inningsNumber < summary.currentInnings
              ? 'completed'
              : 'in_progress',
        },
      });
    }

    return match;
  }

  /**
   * Persists provider deliveries safely inside a transaction:
   * - Existing `sourceEventId` with identical values -> skipped (idempotent).
   * - Existing `sourceEventId` with changed runs/wicket/extras -> updated IN PLACE (`isCorrected = true`).
   * - New `sourceEventId` -> inserted with next monotonic `seq`.
   */
  async syncDeliveries(
    matchId: string,
    deliveries: readonly ProviderDelivery[],
  ): Promise<SyncBallResult> {
    if (deliveries.length === 0) {
      return { inserted: 0, corrected: 0, skippedDuplicates: 0 };
    }

    const toBroadcast: BallBroadcastEvent[] = [];
    let inserted = 0;
    let corrected = 0;
    let skippedDuplicates = 0;

    await this.prisma.$transaction(async (tx) => {
      const inningsRows = await tx.innings.findMany({ where: { matchId } });
      const inningsIdByNumber = new Map(inningsRows.map((i) => [i.inningsNumber, i.id]));

      const lastBall = await tx.ball.findFirst({
        where: { matchId },
        orderBy: { seq: 'desc' },
        select: { seq: true },
      });
      let nextSeq = (lastBall?.seq ?? 0) + 1;

      for (const d of deliveries) {
        const inningsId = inningsIdByNumber.get(d.inningsNumber);
        if (!inningsId) continue;

        const existing = await tx.ball.findUnique({
          where: {
            matchId_sourceEventId: {
              matchId,
              sourceEventId: d.sourceEventId,
            },
          },
        });

        const sourceTimestamp = d.sourceTimestamp ? new Date(d.sourceTimestamp) : null;
        const prismaExtraType = d.extraType === 'penalty' ? 'none' : d.extraType;

        if (existing) {
          const changed =
            existing.runsBat !== d.runsBat ||
            existing.extras !== d.extras ||
            existing.totalRuns !== d.totalRuns ||
            existing.isWicket !== d.isWicket ||
            existing.isLegal !== d.isLegal ||
            existing.extraType !== prismaExtraType;

          if (!changed) {
            skippedDuplicates += 1;
            continue;
          }

          await tx.ball.update({
            where: { id: existing.id },
            data: {
              runsBat: d.runsBat,
              extras: d.extras,
              totalRuns: d.totalRuns,
              extraType: prismaExtraType,
              isLegal: d.isLegal,
              isWicket: d.isWicket,
              wicketType: d.wicketType,
              batter: d.batter.slice(0, 80),
              nonStriker: d.nonStriker?.slice(0, 80) ?? null,
              dismissedBatter: d.dismissedBatter?.slice(0, 80) ?? null,
              bowler: d.bowler.slice(0, 80),
              commentaryText: d.commentaryText,
              sourceTimestamp,
              isCorrected: true,
            },
          });
          corrected += 1;
          continue;
        }

        const seq = nextSeq;
        nextSeq += 1;

        const saved = await tx.ball.create({
          data: {
            matchId,
            inningsId,
            seq,
            sourceEventId: d.sourceEventId,
            sourceTimestamp,
            commentaryText: d.commentaryText,
            isCorrected: false,
            overNumber: d.overNumber,
            ballNumber: d.ballNumber,
            runsBat: d.runsBat,
            extras: d.extras,
            extraType: prismaExtraType,
            totalRuns: d.totalRuns,
            isLegal: d.isLegal,
            isWicket: d.isWicket,
            wicketType: d.wicketType,
            batter: d.batter.slice(0, 80),
            nonStriker: d.nonStriker?.slice(0, 80) ?? null,
            dismissedBatter: d.dismissedBatter?.slice(0, 80) ?? null,
            bowler: d.bowler.slice(0, 80),
          },
        });
        inserted += 1;

        toBroadcast.push({
          type: 'ball',
          seq: saved.seq,
          matchId: saved.matchId,
          innings: d.inningsNumber,
          over: saved.overNumber,
          ball: saved.ballNumber,
          runs: saved.totalRuns,
          extras: {
            type: saved.extraType as BallBroadcastEvent['extras']['type'],
            runs: saved.extras,
          },
          wicket: saved.isWicket,
          wicketType: saved.wicketType as BallBroadcastEvent['wicketType'],
          runsBat: saved.runsBat,
          isLegal: saved.isLegal,
          batter: saved.batter,
          nonStriker: saved.nonStriker,
          dismissedBatter: saved.dismissedBatter,
          bowler: saved.bowler,
          timestamp: saved.createdAt.toISOString(),
        });
      }
    });

    // Broadcast strictly AFTER PostgreSQL commit.
    if (this.eventBus) {
      for (const evt of toBroadcast) {
        await this.eventBus.publishBall(evt.matchId, evt).catch(() => undefined);
      }
    }

    return { inserted, corrected, skippedDuplicates };
  }

  async syncLiveMatches(): Promise<void> {
    if (this.syncing || !this.provider.getCapabilities().configured) return;
    this.syncing = true;
    try {
      const liveMatches = await this.provider.getLiveMatches();
      this.lastGlobalError = null;
      for (const summary of liveMatches) {
        const match = await this.upsertMatchSummary(summary);
        const deliveries = await this.provider
          .getBallByBall(summary.providerMatchId)
          .catch(() => []);
        if (deliveries.length > 0) {
          await this.syncDeliveries(match.id, deliveries);
        }
      }
    } catch (error) {
      this.lastGlobalError =
        error instanceof Error ? error.message : 'Unable to synchronize live matches.';
    } finally {
      this.syncing = false;
    }
  }
}
