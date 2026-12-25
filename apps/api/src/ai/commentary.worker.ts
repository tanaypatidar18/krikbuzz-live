import type { PrismaClient } from '@prisma/client';
import type {
  CommentaryEvent,
  CommentaryItem,
  CommentaryProviderState,
  CommentaryStatusEvent,
  CommentaryStatusSummary,
} from '@krikbuzz/shared';
import { calculateBackoffDelayMs, type RealtimeEventBus } from '../realtime/realtime.bus.js';
import { formatOvers } from '../simulator/simulator.engine.js';
import {
  CommentaryProviderError,
  GeminiCommentaryProvider,
  type CommentaryProvider,
} from './commentary.provider.js';
import { GeminiClient } from './gemini.client.js';

export interface PendingCommentaryJob {
  readonly id: string;
  readonly ballId: string;
  readonly matchId: string;
  readonly seq: number;
  readonly attempts: number;
  readonly context: {
    readonly matchName: string;
    readonly battingTeam: string;
    readonly inningsNumber: number;
    readonly overNumber: number;
    readonly ballNumber: number;
    readonly batter: string;
    readonly bowler: string;
    readonly runsBat: number;
    readonly extras: number;
    readonly extraType: string;
    readonly totalRuns: number;
    readonly isLegal: boolean;
    readonly isWicket: boolean;
    readonly wicketType: string | null;
    readonly dismissedBatter: string | null;
    readonly scoreRuns: number;
    readonly scoreWickets: number;
    readonly legalBalls: number;
  };
}

export interface CommentaryRepository {
  enqueueJobForBall(ballId: string, seq: number): Promise<void>;
  fetchPendingJobs(limit: number): Promise<PendingCommentaryJob[]>;
  markReady(id: string, text: string): Promise<CommentaryItem | null>;
  scheduleRetry(
    id: string,
    attempts: number,
    nextAttemptAt: Date,
    errorMessage: string,
  ): Promise<void>;
  markFailed(id: string, attempts: number, errorMessage: string): Promise<void>;
  listReadyCommentary(matchId: string, limit?: number): Promise<CommentaryItem[]>;
}

export class PrismaCommentaryRepository implements CommentaryRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async enqueueJobForBall(ballId: string, seq: number): Promise<void> {
    await this.prisma.commentary.createMany({
      data: [{ ballId, seq, text: '', status: 'pending' }],
      skipDuplicates: true,
    });
  }

  async fetchPendingJobs(limit: number): Promise<PendingCommentaryJob[]> {
    const now = new Date();
    const rows = await this.prisma.commentary.findMany({
      where: {
        status: 'pending',
        nextAttemptAt: { lte: now },
      },
      orderBy: [{ seq: 'asc' }],
      take: limit,
      include: {
        ball: {
          include: {
            match: { select: { name: true } },
            innings: { select: { battingTeam: true, inningsNumber: true } },
          },
        },
      },
    });

    const jobs: PendingCommentaryJob[] = [];
    for (const row of rows) {
      const priorBalls = await this.prisma.ball.findMany({
        where: {
          inningsId: row.ball.inningsId,
          seq: { lte: row.ball.seq },
        },
        select: {
          totalRuns: true,
          isWicket: true,
          wicketType: true,
          isLegal: true,
        },
      });
      const scoreRuns = priorBalls.reduce((sum, b) => sum + b.totalRuns, 0);
      const scoreWickets = priorBalls.filter(
        (b) => b.isWicket && b.wicketType !== 'retired_hurt',
      ).length;
      const legalBalls = priorBalls.filter((b) => b.isLegal).length;

      jobs.push({
        id: row.id,
        ballId: row.ballId,
        matchId: row.ball.matchId,
        seq: row.seq,
        attempts: row.attempts,
        context: {
          matchName: row.ball.match.name,
          battingTeam: row.ball.innings.battingTeam,
          inningsNumber: row.ball.innings.inningsNumber,
          overNumber: row.ball.overNumber,
          ballNumber: row.ball.ballNumber,
          batter: row.ball.batter,
          bowler: row.ball.bowler,
          runsBat: row.ball.runsBat,
          extras: row.ball.extras,
          extraType: row.ball.extraType,
          totalRuns: row.ball.totalRuns,
          isLegal: row.ball.isLegal,
          isWicket: row.ball.isWicket,
          wicketType: row.ball.wicketType,
          dismissedBatter: row.ball.dismissedBatter,
          scoreRuns,
          scoreWickets,
          legalBalls,
        },
      });
    }
    return jobs;
  }

  async markReady(id: string, text: string): Promise<CommentaryItem | null> {
    const updated = await this.prisma.commentary.updateMany({
      where: { id, status: 'pending' },
      data: {
        text: text.slice(0, 400),
        status: 'ready',
        lastError: null,
      },
    });
    if (updated.count === 0) return null;

    const row = await this.prisma.commentary.findUnique({ where: { id } });
    if (!row) return null;
    return {
      id: row.id,
      ballId: row.ballId,
      seq: row.seq,
      text: row.text,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async scheduleRetry(
    id: string,
    attempts: number,
    nextAttemptAt: Date,
    errorMessage: string,
  ): Promise<void> {
    await this.prisma.commentary.updateMany({
      where: { id, status: 'pending' },
      data: { attempts, nextAttemptAt, lastError: errorMessage.slice(0, 500) },
    });
  }

  async markFailed(id: string, attempts: number, errorMessage: string): Promise<void> {
    await this.prisma.commentary.updateMany({
      where: { id, status: 'pending' },
      data: { status: 'failed', attempts, lastError: errorMessage.slice(0, 500) },
    });
  }

  async listReadyCommentary(matchId: string, limit = 50): Promise<CommentaryItem[]> {
    const rows = await this.prisma.commentary.findMany({
      where: {
        status: 'ready',
        ball: { matchId },
      },
      orderBy: { seq: 'desc' },
      take: limit,
    });
    return rows.reverse().map((row) => ({
      id: row.id,
      ballId: row.ballId,
      seq: row.seq,
      text: row.text,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
    }));
  }
}

const COMMENTARY_SYSTEM_INSTRUCTION = `You are a live cricket broadcast commentator.
Write EXACTLY ONE concise, energetic sentence describing the delivery using ONLY the verified facts provided in JSON.
NEVER invent statistics, player milestones, venue details, or events not explicitly supplied.
Do not use markdown or quotes. Keep output under 220 characters.`;

export function buildCommentaryPrompt(job: PendingCommentaryJob): string {
  const c = job.context;
  const overs = formatOvers(c.legalBalls);
  return JSON.stringify({
    match: c.matchName,
    innings: c.inningsNumber,
    battingTeam: c.battingTeam,
    delivery: `${c.overNumber}.${c.ballNumber}`,
    batter: c.batter,
    bowler: c.bowler,
    runsBat: c.runsBat,
    extras: c.extras,
    extraType: c.extraType,
    totalRunsOnBall: c.totalRuns,
    isLegal: c.isLegal,
    isWicket: c.isWicket,
    wicketType: c.wicketType,
    dismissedBatter: c.dismissedBatter,
    scoreAfterBall: `${c.scoreRuns}/${c.scoreWickets} (${overs} ov)`,
  });
}

export interface CommentaryWorkerOptions {
  readonly batchSize?: number;
  readonly pollIntervalMs?: number;
  readonly maxAttempts?: number;
}

/**
 * Durable, non-blocking asynchronous worker that generates Gemini AI commentary
 * from persisted PostgreSQL deliveries and publishes `commentary` events.
 *
 * - Never blocks ball persistence or live scoreboard WebSocket broadcasting.
 * - Leaves jobs pending honestly when Gemini is unconfigured (never fakes AI copy).
 * - Uses bounded exponential backoff retries and guarded idempotent completion.
 */
function isCommentaryProvider(
  value: CommentaryProvider | GeminiClient | null,
): value is CommentaryProvider {
  return Boolean(value && typeof (value as CommentaryProvider).generateCommentary === 'function');
}

export class CommentaryWorker {
  private readonly batchSize: number;
  private readonly pollIntervalMs: number;
  private readonly maxAttempts: number;
  private readonly provider: CommentaryProvider | null;
  private timer: NodeJS.Timeout | null = null;
  private processing = false;
  private needsRepass = false;
  private cooldownUntilMs = 0;
  private statusState: CommentaryProviderState;
  private statusMessage: string | null = null;
  private lastBroadcastStatusKey = '';

  constructor(
    private readonly repo: CommentaryRepository,
    providerOrGemini: CommentaryProvider | GeminiClient | null,
    private readonly eventBus?: RealtimeEventBus,
    options: CommentaryWorkerOptions = {},
  ) {
    this.batchSize = options.batchSize ?? 10;
    this.pollIntervalMs = options.pollIntervalMs ?? 1500;
    this.maxAttempts = options.maxAttempts ?? 5;
    this.provider = isCommentaryProvider(providerOrGemini)
      ? providerOrGemini
      : providerOrGemini instanceof GeminiClient
        ? new GeminiCommentaryProvider(providerOrGemini)
        : null;
    this.statusState = this.provider?.isConfigured ? 'idle' : 'unconfigured';
    this.statusMessage = this.provider?.isConfigured
      ? null
      : `AI commentary provider (${this.provider?.name ?? 'none'}) is not configured.`;
  }

  getStatus(): CommentaryStatusSummary {
    if (this.provider?.getStatusSummary) {
      return this.provider.getStatusSummary();
    }

    const providerName = this.provider?.name ?? 'gemini';
    if (!this.provider?.isConfigured) {
      return {
        provider: providerName,
        state: 'unconfigured',
        retryAt: null,
        message: this.statusMessage ?? `AI commentary provider (${providerName}) is not configured.`,
        providers: {
          gemini: providerName === 'gemini' ? 'unconfigured' : 'unconfigured',
          groq: providerName === 'groq' ? 'unconfigured' : 'unconfigured',
        },
      };
    }

    const now = Date.now();
    const retryAt = this.cooldownUntilMs > now ? new Date(this.cooldownUntilMs).toISOString() : null;
    const state: CommentaryProviderState = this.processing
      ? 'generating'
      : this.cooldownUntilMs > now && this.statusState === 'quota_paused'
        ? 'quota_paused'
        : this.cooldownUntilMs > now && this.statusState === 'error'
          ? 'error'
          : this.statusState;

    return {
      provider: providerName,
      state,
      retryAt,
      message: this.statusMessage,
      providers: {
        gemini:
          providerName === 'gemini'
            ? state === 'quota_paused'
              ? 'quota_exhausted'
              : state === 'error'
                ? 'error'
                : 'ok'
            : 'unconfigured',
        groq:
          providerName === 'groq'
            ? state === 'quota_paused'
              ? 'quota_exhausted'
              : state === 'error'
                ? 'error'
                : 'ok'
            : 'unconfigured',
      },
    };
  }

  private emitStatusIfChanged(matchId: string): void {
    if (!this.eventBus?.publishEvent) return;
    const summary = this.getStatus();
    const providers = summary.providers ?? {
      gemini: summary.provider === 'gemini' ? 'ok' : 'unconfigured',
      groq: summary.provider === 'groq' ? 'ok' : 'unconfigured',
    };
    const key = `${matchId}:${summary.provider}:${summary.state}:${providers.gemini}:${providers.groq}:${summary.retryAt ?? ''}`;
    if (key === this.lastBroadcastStatusKey) return;
    this.lastBroadcastStatusKey = key;

    const event: CommentaryStatusEvent = {
      type: 'commentary_status',
      matchId,
      provider: summary.provider,
      state: summary.state,
      retryAt: summary.retryAt,
      message: summary.message,
      providers,
      timestamp: new Date().toISOString(),
    };
    void this.eventBus.publishEvent(matchId, event).catch(() => undefined);
  }

  private runSafely(): void {
    void this.processPending().catch((error: unknown) => {
      console.warn(
        '[commentary-worker] Batch skipped:',
        error instanceof Error ? error.message : 'Unknown error',
      );
    });
  }

  start(): void {
    if (this.timer || !this.provider?.isConfigured) return;
    this.timer = setInterval(() => {
      this.runSafely();
    }, this.pollIntervalMs);
    this.timer.unref?.();
    this.runSafely();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  kick(): void {
    if (!this.provider?.isConfigured) return;
    this.runSafely();
  }

  async processPending(): Promise<{ readonly completed: number; readonly retried: number }> {
    if (!this.provider?.isConfigured) {
      this.statusState = 'unconfigured';
      return { completed: 0, retried: 0 };
    }
    if (this.cooldownUntilMs > Date.now()) {
      return { completed: 0, retried: 0 };
    }
    if (this.processing) {
      this.needsRepass = true;
      return { completed: 0, retried: 0 };
    }

    this.processing = true;
    let completed = 0;
    let retried = 0;

    try {
      do {
        this.needsRepass = false;
        const jobs = await this.repo.fetchPendingJobs(this.batchSize);

        for (const job of jobs) {
          if (this.cooldownUntilMs > Date.now()) {
            break;
          }
          try {
            const rawText = await this.provider.generateCommentary({
              systemInstruction: COMMENTARY_SYSTEM_INSTRUCTION,
              userPrompt: buildCommentaryPrompt(job),
              maxOutputTokens: 280,
              temperature: 0.4,
            });
            const cleaned = rawText.replace(/\s+/g, ' ').trim().slice(0, 320);
            if (!cleaned) {
              throw new CommentaryProviderError({
                message: `${this.provider.name} returned an empty commentary response.`,
                kind: 'invalid_response',
                retryable: true,
              });
            }

            const saved = await this.repo.markReady(job.id, cleaned);
            this.cooldownUntilMs = 0;
            this.statusState = this.provider.name === 'groq' ? 'groq_backup_active' : 'gemini_active';
            this.statusMessage = null;
            this.emitStatusIfChanged(job.matchId);
            if (saved) {
              completed += 1;
              if (this.eventBus?.publishEvent) {
                const event: CommentaryEvent = {
                  type: 'commentary',
                  matchId: job.matchId,
                  seq: saved.seq,
                  commentaryId: saved.id,
                  text: saved.text,
                  createdAt: saved.createdAt,
                };
                void this.eventBus.publishEvent(job.matchId, event).catch(() => undefined);
              }
            }
          } catch (error) {
            const msg = error instanceof Error ? error.message : 'Commentary generation error';
            const kind =
              error instanceof CommentaryProviderError ? error.kind : 'provider_error';
            const retryAfterMs =
              error instanceof CommentaryProviderError ? error.retryAfterMs : null;
            const retryable =
              error instanceof CommentaryProviderError ? error.retryable : true;

            if (kind === 'quota_exhausted') {
              const pauseMs = Math.min(Math.max(retryAfterMs ?? 15 * 60_000, 60_000), 60 * 60_000);
              this.cooldownUntilMs = Date.now() + pauseMs;
              const summary = this.getStatus();
              this.statusState = summary.state === 'limit_reached' ? 'limit_reached' : 'quota_paused';
              this.statusMessage =
                summary.message ??
                `${this.provider.name.toUpperCase()} daily quota reached. Commentary paused until retry.`;
              // Leave job pending without incrementing attempts so exhausted quota doesn't burn retries.
              try {
                await this.repo.scheduleRetry(
                  job.id,
                  job.attempts,
                  new Date(this.cooldownUntilMs),
                  msg,
                );
              } catch (repoError) {
                console.warn(
                  `[commentary-worker] Failed to pause job ${job.id}:`,
                  repoError instanceof Error ? repoError.message : 'Unknown error',
                );
              }
              this.emitStatusIfChanged(job.matchId);
              retried += 1;
              break;
            }

            if (kind === 'auth') {
              this.cooldownUntilMs = Date.now() + 10 * 60_000;
              this.statusState = 'error';
              this.statusMessage = `${this.provider.name.toUpperCase()} authentication failed. Check server API key configuration.`;
              try {
                await this.repo.scheduleRetry(
                  job.id,
                  job.attempts,
                  new Date(this.cooldownUntilMs),
                  msg,
                );
              } catch (repoError) {
                console.warn(
                  `[commentary-worker] Failed to pause auth-errored job ${job.id}:`,
                  repoError instanceof Error ? repoError.message : 'Unknown error',
                );
              }
              this.emitStatusIfChanged(job.matchId);
              retried += 1;
              break;
            }

            if (kind === 'rate_limit') {
              const pauseMs = Math.min(Math.max(retryAfterMs ?? 10_000, 2_000), 5 * 60_000);
              this.cooldownUntilMs = Date.now() + pauseMs;
              const summary = this.getStatus();
              this.statusState = summary.state === 'limit_reached' ? 'limit_reached' : 'quota_paused';
              this.statusMessage =
                summary.message ?? `${this.provider.name.toUpperCase()} rate limit reached. Retrying shortly.`;
            } else {
              this.statusState = 'error';
              this.statusMessage = `${this.provider.name.toUpperCase()} commentary temporarily unavailable.`;
            }
            this.emitStatusIfChanged(job.matchId);

            const nextAttempts = job.attempts + 1;
            try {
              if (!retryable || nextAttempts >= this.maxAttempts) {
                await this.repo.markFailed(job.id, nextAttempts, msg);
              } else {
                const delayMs =
                  kind === 'rate_limit' && retryAfterMs
                    ? Math.min(Math.max(retryAfterMs, 2_000), 5 * 60_000)
                    : calculateBackoffDelayMs(nextAttempts, {
                        baseMs: 1000,
                        maxMs: 30_000,
                      });
                await this.repo.scheduleRetry(
                  job.id,
                  nextAttempts,
                  new Date(Date.now() + delayMs),
                  msg,
                );
              }
            } catch (repoError) {
              console.warn(
                `[commentary-worker] Failed to update job ${job.id} (possibly deleted by reset):`,
                repoError instanceof Error ? repoError.message : 'Unknown error',
              );
            }
            retried += 1;
            if (kind === 'rate_limit') {
              break;
            }
          }
        }
      } while (this.needsRepass && this.cooldownUntilMs <= Date.now());
    } finally {
      this.processing = false;
    }

    return { completed, retried };
  }
}
