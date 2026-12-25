import { z } from 'zod';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  inningsSummarySchema,
  summaryHighlightSchema,
  type InningsSummary,
  type SummaryHighlight,
} from '@krikbuzz/shared';
import { AppError } from '../middleware/error-handler.js';
import type { SimulatorRepository } from '../simulator/simulator.repository.js';
import { reconstructMatchScoreboard } from '../simulator/simulator.engine.js';
import type {
  ReconstructedMatchScoreboard,
  StoredBallRecord,
} from '../simulator/simulator.types.js';
import type { GeminiClient } from './gemini.client.js';

export type ThreeHighlightsTuple = [SummaryHighlight, SummaryHighlight, SummaryHighlight];

export interface InningsSummaryRepository {
  findByMatch(matchId: string): Promise<InningsSummary[]>;
  findOne(matchId: string, inningsNumber: number): Promise<InningsSummary | null>;
  saveIfAbsent(params: {
    readonly matchId: string;
    readonly inningsNumber: number;
    readonly highlights: ThreeHighlightsTuple;
    readonly generatedBy: 'gemini' | 'deterministic';
  }): Promise<InningsSummary>;
  upsert(params: {
    readonly matchId: string;
    readonly inningsNumber: number;
    readonly highlights: ThreeHighlightsTuple;
    readonly generatedBy: 'gemini' | 'deterministic';
  }): Promise<InningsSummary>;
}

export class PrismaInningsSummaryRepository implements InningsSummaryRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private mapRow(row: {
    id: string;
    matchId: string;
    inningsNumber: number;
    highlights: unknown;
    generatedBy: string;
    createdAt: Date;
  }): InningsSummary {
    return inningsSummarySchema.parse({
      id: row.id,
      matchId: row.matchId,
      inningsNumber: row.inningsNumber,
      highlights: row.highlights,
      generatedBy: row.generatedBy === 'gemini' ? 'gemini' : 'deterministic',
      createdAt: row.createdAt.toISOString(),
    });
  }

  async findByMatch(matchId: string): Promise<InningsSummary[]> {
    const rows = await this.prisma.inningsSummary.findMany({
      where: { matchId },
      orderBy: { inningsNumber: 'asc' },
    });
    return rows.map((r) => this.mapRow(r));
  }

  async findOne(matchId: string, inningsNumber: number): Promise<InningsSummary | null> {
    const row = await this.prisma.inningsSummary.findUnique({
      where: { matchId_inningsNumber: { matchId, inningsNumber } },
    });
    return row ? this.mapRow(row) : null;
  }

  async saveIfAbsent(params: {
    readonly matchId: string;
    readonly inningsNumber: number;
    readonly highlights: ThreeHighlightsTuple;
    readonly generatedBy: 'gemini' | 'deterministic';
  }): Promise<InningsSummary> {
    const existing = await this.findOne(params.matchId, params.inningsNumber);
    if (existing) return existing;

    await this.prisma.inningsSummary.createMany({
      data: [
        {
          matchId: params.matchId,
          inningsNumber: params.inningsNumber,
          highlights: params.highlights as unknown as Prisma.InputJsonValue,
          status: 'ready',
          generatedBy: params.generatedBy,
        },
      ],
      skipDuplicates: true,
    });
    const created = await this.findOne(params.matchId, params.inningsNumber);
    if (!created) {
      throw new Error('Failed to load persisted innings summary.');
    }
    return created;
  }

  async upsert(params: {
    readonly matchId: string;
    readonly inningsNumber: number;
    readonly highlights: ThreeHighlightsTuple;
    readonly generatedBy: 'gemini' | 'deterministic';
  }): Promise<InningsSummary> {
    const row = await this.prisma.inningsSummary.upsert({
      where: {
        matchId_inningsNumber: {
          matchId: params.matchId,
          inningsNumber: params.inningsNumber,
        },
      },
      create: {
        matchId: params.matchId,
        inningsNumber: params.inningsNumber,
        highlights: params.highlights as unknown as Prisma.InputJsonValue,
        status: 'ready',
        generatedBy: params.generatedBy,
      },
      update: {
        highlights: params.highlights as unknown as Prisma.InputJsonValue,
        generatedBy: params.generatedBy,
        status: 'ready',
      },
    });
    return this.mapRow(row);
  }
}

/**
 * Extracts strictly 3 verified, traceable innings highlights directly from
 * persisted PostgreSQL deliveries and reconstructed statistics.
 * Never fabricates events when an innings has limited data.
 */
export function buildVerifiedInningsHighlights(
  board: ReconstructedMatchScoreboard,
  inningsNumber: number,
  balls: readonly StoredBallRecord[],
): ThreeHighlightsTuple {
  const innings = board.innings.find((i) => i.inningsNumber === inningsNumber);
  if (!innings) {
    throw new AppError(404, 'INNINGS_NOT_FOUND', `Innings ${inningsNumber} was not found.`);
  }

  const innBalls = balls.filter((b) => b.inningsId === innings.id).sort((a, b) => a.seq - b.seq);
  const lastSeq = innBalls[innBalls.length - 1]?.seq ?? 0;

  // Highlight 1: Top batting contribution
  const topBatter = [...innings.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
  const topBatterBall = topBatter
    ? [...innBalls].reverse().find((b) => b.batter === topBatter.name)
    : undefined;
  const h1: SummaryHighlight = topBatter
    ? {
        title: `Top Knock: ${topBatter.name}`,
        description: `${topBatter.name} scored ${topBatter.runs} off ${topBatter.balls} balls (${topBatter.fours}x4, ${topBatter.sixes}x6, SR ${topBatter.strikeRate.toFixed(1)}).`,
        seq: topBatterBall?.seq ?? lastSeq,
        player: topBatter.name,
      }
    : {
        title: 'Limited Batting Data',
        description: `${innings.battingTeam} finished at ${innings.runs}/${innings.wickets} (${innings.overs} ov) with no recorded batting milestones.`,
        seq: lastSeq,
        player: null,
      };

  // Highlight 2: Leading bowling spell (only bowlers who actually bowled a delivery)
  const activeBowlers = innings.bowlers.filter((b) => b.overs !== '0.0' || b.runsConceded > 0);
  const topBowler = [...activeBowlers].sort(
    (a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded,
  )[0];
  const topBowlerBall = topBowler
    ? [...innBalls].reverse().find((b) => b.bowler === topBowler.name && (b.isWicket || b.isLegal))
    : undefined;
  const h2: SummaryHighlight = topBowler
    ? {
        title: `Bowling Leader: ${topBowler.name}`,
        description: `${topBowler.name} returned ${topBowler.wickets}/${topBowler.runsConceded} in ${topBowler.overs} overs (economy ${topBowler.economy.toFixed(2)}).`,
        seq: topBowlerBall?.seq ?? lastSeq,
        player: topBowler.name,
      }
    : {
        title: 'Limited Bowling Data',
        description: `No completed bowling spells were recorded for innings ${inningsNumber}.`,
        seq: lastSeq,
        player: null,
      };

  // Highlight 3: Highest-scoring over (or final innings finish)
  const runsByOver = new Map<number, { runs: number; lastSeq: number }>();
  for (const b of innBalls) {
    const cur = runsByOver.get(b.overNumber) ?? { runs: 0, lastSeq: b.seq };
    cur.runs += b.totalRuns;
    cur.lastSeq = b.seq;
    runsByOver.set(b.overNumber, cur);
  }
  const bestOver = Array.from(runsByOver.entries()).sort((a, b) => b[1].runs - a[1].runs)[0];
  const h3: SummaryHighlight = bestOver
    ? {
        title: `Biggest Over: Over ${bestOver[0] + 1}`,
        description: `${innings.battingTeam} took ${bestOver[1].runs} runs in Over ${bestOver[0] + 1} on the way to ${innings.runs}/${innings.wickets} (${innings.overs} ov).`,
        seq: bestOver[1].lastSeq,
        player: null,
      }
    : {
        title: 'Innings Total',
        description: `${innings.battingTeam} closed on ${innings.runs}/${innings.wickets} in ${innings.overs} overs.`,
        seq: lastSeq,
        player: null,
      };

  return [
    summaryHighlightSchema.parse(h1),
    summaryHighlightSchema.parse(h2),
    summaryHighlightSchema.parse(h3),
  ];
}

const geminiPolishedHighlightsSchema = z.object({
  highlights: z.tuple([
    z.object({ title: z.string().min(1).max(80), description: z.string().min(1).max(260) }),
    z.object({ title: z.string().min(1).max(80), description: z.string().min(1).max(260) }),
    z.object({ title: z.string().min(1).max(80), description: z.string().min(1).max(260) }),
  ]),
});

const SUMMARY_SYSTEM_INSTRUCTION = `You are a cricket highlights editor.
Rewrite the 3 supplied verified innings highlights into crisp, engaging broadcast titles and 1-sentence descriptions.
Return EXACTLY 3 highlights in the exact same order.
NEVER invent statistics, players, or events not present in the input facts.
Respond ONLY with JSON matching { "highlights": [{ "title": "...", "description": "..." }, ...] }.`;

export class InningsSummaryService {
  constructor(
    private readonly summaryRepo: InningsSummaryRepository,
    private readonly simRepo: SimulatorRepository,
    private readonly geminiClient: GeminiClient | null,
  ) {}

  async listSummaries(matchIdOrSlug: string): Promise<{
    readonly matchId: string;
    readonly summaries: InningsSummary[];
  }> {
    const match = await this.simRepo.findMatchByIdOrSlug(matchIdOrSlug);
    if (!match) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchIdOrSlug}' was not found.`);
    }
    const summaries = await this.summaryRepo.findByMatch(match.id);
    return { matchId: match.id, summaries };
  }

  async generateForCompletedInnings(params: {
    readonly matchIdOrSlug: string;
    readonly inningsNumber: number;
    readonly forceRegenerate?: boolean;
  }): Promise<InningsSummary> {
    const match = await this.simRepo.findMatchByIdOrSlug(params.matchIdOrSlug);
    if (!match) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${params.matchIdOrSlug}' was not found.`);
    }

    if (!params.forceRegenerate) {
      const existing = await this.summaryRepo.findOne(match.id, params.inningsNumber);
      if (existing) return existing;
    }

    const [inningsRows, balls] = await Promise.all([
      this.simRepo.getInnings(match.id),
      this.simRepo.getBalls(match.id, 0),
    ]);
    const board = reconstructMatchScoreboard(match, inningsRows, balls);
    const innings = board.innings.find((i) => i.inningsNumber === params.inningsNumber);
    if (!innings) {
      throw new AppError(
        404,
        'INNINGS_NOT_FOUND',
        `Innings ${params.inningsNumber} was not found.`,
      );
    }
    if (innings.status !== 'completed') {
      throw new AppError(
        409,
        'INNINGS_NOT_COMPLETE',
        `Innings ${params.inningsNumber} is not complete yet; summary cannot be generated.`,
      );
    }

    const baseHighlights = buildVerifiedInningsHighlights(board, params.inningsNumber, balls);
    let finalHighlights: ThreeHighlightsTuple = baseHighlights;
    let generatedBy: 'gemini' | 'deterministic' = 'deterministic';

    if (this.geminiClient?.isConfigured) {
      try {
        const polished = await this.geminiClient.generateJson({
          systemInstruction: SUMMARY_SYSTEM_INSTRUCTION,
          userPrompt: JSON.stringify({
            match: board.name,
            innings: params.inningsNumber,
            battingTeam: innings.battingTeam,
            total: `${innings.runs}/${innings.wickets} (${innings.overs} ov)`,
            verifiedHighlights: baseHighlights,
          }),
          schema: geminiPolishedHighlightsSchema,
          maxOutputTokens: 800,
          temperature: 0.2,
        });

        // Always keep backend-verified seq and player attribution intact!
        finalHighlights = [
          {
            title: polished.highlights[0].title,
            description: polished.highlights[0].description,
            seq: baseHighlights[0].seq,
            player: baseHighlights[0].player,
          },
          {
            title: polished.highlights[1].title,
            description: polished.highlights[1].description,
            seq: baseHighlights[1].seq,
            player: baseHighlights[1].player,
          },
          {
            title: polished.highlights[2].title,
            description: polished.highlights[2].description,
            seq: baseHighlights[2].seq,
            player: baseHighlights[2].player,
          },
        ];
        generatedBy = 'gemini';
      } catch {
        // Fall back safely to verified deterministic highlights.
      }
    }

    if (params.forceRegenerate) {
      return this.summaryRepo.upsert({
        matchId: match.id,
        inningsNumber: params.inningsNumber,
        highlights: finalHighlights,
        generatedBy,
      });
    }

    return this.summaryRepo.saveIfAbsent({
      matchId: match.id,
      inningsNumber: params.inningsNumber,
      highlights: finalHighlights,
      generatedBy,
    });
  }
}
