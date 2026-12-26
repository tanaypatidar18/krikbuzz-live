import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import type {
  CommentaryEvent,
  CommentaryItem,
  CommentaryProviderState,
  CommentarySource,
  CommentaryStatusEvent,
  CommentaryStatusSummary,
} from '@krikbuzz/shared';
import { calculateBackoffDelayMs, type RealtimeEventBus } from '../realtime/realtime.bus.js';
import type { MatchViewerPresence } from '../realtime/viewer-presence.js';
import { formatOvers } from '../simulator/simulator.engine.js';
import {
  CommentaryProviderError,
  GeminiCommentaryProvider,
  type CommentaryProvider,
  type CommentaryProviderName,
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

export interface ClaimCommentaryOptions {
  readonly limit: number;
  readonly workerId: string;
  readonly leaseMs: number;
  readonly matchIds?: readonly string[] | undefined;
  readonly maxAgeMs?: number | undefined;
  readonly prioritizeLatest?: boolean | undefined;
}

export interface CommentaryAttribution {
  readonly source: CommentarySource;
  readonly provider?: CommentaryProviderName | null | undefined;
  readonly model?: string | null | undefined;
}

export interface CommentaryRepository {
  enqueueJobForBall(ballId: string, seq: number): Promise<void>;
  fetchPendingJobs(limit: number): Promise<PendingCommentaryJob[]>;
  claimPendingJobs?(options: ClaimCommentaryOptions): Promise<PendingCommentaryJob[]>;
  expireStalePending?(maxAgeMs: number): Promise<number>;
  markReady(id: string, text: string, meta?: CommentaryAttribution): Promise<CommentaryItem | null>;
  markAiGenerated?(
    id: string,
    text: string,
    meta: { readonly provider: CommentaryProviderName; readonly model: string | null },
  ): Promise<CommentaryItem | null>;
  markFallback?(
    id: string,
    text: string,
    errorMessage?: string | null,
  ): Promise<CommentaryItem | null>;
  scheduleRetry(
    id: string,
    attempts: number,
    nextAttemptAt: Date,
    errorMessage: string,
  ): Promise<void>;
  markFailed(id: string, attempts: number, errorMessage: string): Promise<void>;
  listReadyCommentary(matchId: string, limit?: number): Promise<CommentaryItem[]>;
}

function toCommentaryItem(row: {
  id: string;
  ballId: string;
  seq: number;
  text: string;
  status: 'pending' | 'ready' | 'failed';
  source?: 'pending' | 'ai_generated' | 'fallback' | 'failed';
  provider?: string | null;
  model?: string | null;
  createdAt: Date;
}): CommentaryItem {
  const providerVal = row.provider === 'gemini' || row.provider === 'groq' ? row.provider : null;
  return {
    id: row.id,
    ballId: row.ballId,
    seq: row.seq,
    text: row.text,
    status: row.status,
    source: row.source ?? (row.status === 'ready' ? 'ai_generated' : row.status),
    provider: providerVal,
    model: row.model ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export class PrismaCommentaryRepository implements CommentaryRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async enqueueJobForBall(ballId: string, seq: number): Promise<void> {
    await this.prisma.commentary.createMany({
      data: [{ ballId, seq, text: '', status: 'pending', source: 'pending' }],
      skipDuplicates: true,
    });
  }

  private async hydrateJobsByIds(ids: readonly string[]): Promise<PendingCommentaryJob[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.commentary.findMany({
      where: { id: { in: [...ids] } },
      include: {
        ball: {
          include: {
            match: { select: { name: true } },
            innings: { select: { battingTeam: true, inningsNumber: true } },
          },
        },
      },
    });

    // Preserve requested ID ordering (newest-first when claimed by seq DESC).
    const order = new Map(ids.map((id, idx) => [id, idx]));
    rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

    // Batch cumulative score lookups per innings (eliminates N+1 query pattern).
    const inningsIds = [...new Set(rows.map((r) => r.ball.inningsId))];
    const allInningsBalls =
      inningsIds.length > 0
        ? await this.prisma.ball.findMany({
            where: { inningsId: { in: inningsIds } },
            orderBy: { seq: 'asc' },
            select: {
              inningsId: true,
              seq: true,
              totalRuns: true,
              isWicket: true,
              wicketType: true,
              isLegal: true,
            },
          })
        : [];
    const ballsByInnings = new Map<string, typeof allInningsBalls>();
    for (const b of allInningsBalls) {
      let arr = ballsByInnings.get(b.inningsId);
      if (!arr) {
        arr = [];
        ballsByInnings.set(b.inningsId, arr);
      }
      arr.push(b);
    }

    return rows.map((row) => {
      const innBalls = ballsByInnings.get(row.ball.inningsId) ?? [];
      let scoreRuns = 0;
      let scoreWickets = 0;
      let legalBalls = 0;
      for (const b of innBalls) {
        if (b.seq > row.ball.seq) break;
        scoreRuns += b.totalRuns;
        if (b.isWicket && b.wicketType !== 'retired_hurt') scoreWickets += 1;
        if (b.isLegal) legalBalls += 1;
      }

      return {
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
      };
    });
  }

  async fetchPendingJobs(limit: number): Promise<PendingCommentaryJob[]> {
    const now = new Date();
    const rows = await this.prisma.commentary.findMany({
      where: {
        status: 'pending',
        nextAttemptAt: { lte: now },
        OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
      },
      orderBy: [{ seq: 'desc' }],
      take: limit,
      select: { id: true },
    });
    return this.hydrateJobsByIds(rows.map((r) => r.id));
  }

  /**
   * Multi-instance-safe atomic job claim using PostgreSQL `FOR UPDATE SKIP LOCKED`.
   * Guarantees two concurrent API instances never call AI providers for the same ball.
   */
  async claimPendingJobs(options: ClaimCommentaryOptions): Promise<PendingCommentaryJob[]> {
    const limit = Math.max(1, Math.min(50, Math.floor(options.limit)));
    if (options.matchIds && options.matchIds.length === 0) {
      return [];
    }

    const leaseSecs = Math.max(5, Math.ceil(options.leaseMs / 1000));
    const maxAgeSecs = options.maxAgeMs !== undefined ? Math.max(1, options.maxAgeMs / 1000) : null;
    const matchFilter =
      options.matchIds && options.matchIds.length > 0
        ? Prisma.sql`AND b.match_id = ANY(${[...options.matchIds]}::uuid[])`
        : Prisma.empty;
    // Prisma stores UTC wall-clock values in TIMESTAMP(3) without time zone, so compare
    // against `(NOW() AT TIME ZONE 'UTC')` so leasing behaves identically regardless of server TZ.
    const ageFilter =
      maxAgeSecs !== null
        ? Prisma.sql`AND c.created_at >= (NOW() AT TIME ZONE 'UTC') - make_interval(secs => ${maxAgeSecs}::double precision)`
        : Prisma.empty;
    const orderSql =
      options.prioritizeLatest === false
        ? Prisma.sql`ORDER BY c.seq ASC`
        : Prisma.sql`ORDER BY c.seq DESC`;

    const claimedRows = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      WITH claimed AS (
        SELECT c.id
        FROM "commentaries" c
        INNER JOIN "balls" b ON b.id = c.ball_id
        WHERE c.status = 'pending'::"CommentaryStatus"
          AND c.next_attempt_at <= (NOW() AT TIME ZONE 'UTC')
          AND (c.locked_until IS NULL OR c.locked_until < (NOW() AT TIME ZONE 'UTC'))
          ${ageFilter}
          ${matchFilter}
        ${orderSql}
        LIMIT ${limit}
        FOR UPDATE OF c SKIP LOCKED
      )
      UPDATE "commentaries" c
      SET locked_until = (NOW() AT TIME ZONE 'UTC') + make_interval(secs => ${leaseSecs}::double precision),
          worker_id = ${options.workerId}
      FROM claimed
      WHERE c.id = claimed.id
      RETURNING c.id
    `);

    return this.hydrateJobsByIds(claimedRows.map((r) => r.id));
  }

  async expireStalePending(maxAgeMs: number): Promise<number> {
    const cutoff = new Date(Date.now() - Math.max(10_000, maxAgeMs));
    const res = await this.prisma.commentary.updateMany({
      where: {
        status: 'pending',
        createdAt: { lt: cutoff },
      },
      data: {
        status: 'failed',
        source: 'failed',
        lockedUntil: null,
        workerId: null,
        lastError: 'Expired: delivery occurred while no viewers were connected.',
      },
    });
    return res.count;
  }

  async markReady(
    id: string,
    text: string,
    meta?: CommentaryAttribution,
  ): Promise<CommentaryItem | null> {
    const source = meta?.source ?? 'ai_generated';
    if (source === 'ai_generated') {
      return this.markAiGenerated(id, text, {
        provider: meta?.provider ?? 'gemini',
        model: meta?.model ?? null,
      });
    }
    return this.markFallback(id, text, null);
  }

  /**
   * Writes genuine AI commentary and supports in-place upgrade of an existing
   * `fallback` record against the same unique `ballId` (never duplicates).
   */
  async markAiGenerated(
    id: string,
    text: string,
    meta: { readonly provider: CommentaryProviderName; readonly model: string | null },
  ): Promise<CommentaryItem | null> {
    const updated = await this.prisma.commentary.updateMany({
      where: {
        id,
        OR: [{ status: 'pending' }, { source: 'fallback' }],
      },
      data: {
        text: text.slice(0, 400),
        status: 'ready',
        source: 'ai_generated',
        provider: meta.provider,
        model: meta.model,
        lockedUntil: null,
        workerId: null,
        lastError: null,
      },
    });
    if (updated.count === 0) return null;

    const row = await this.prisma.commentary.findUnique({ where: { id } });
    return row ? toCommentaryItem(row) : null;
  }

  /**
   * Writes explicitly labeled `fallback` commentary without ever overwriting
   * existing `ai_generated` commentary.
   */
  async markFallback(
    id: string,
    text: string,
    errorMessage: string | null = null,
  ): Promise<CommentaryItem | null> {
    const updated = await this.prisma.commentary.updateMany({
      where: { id, status: 'pending' },
      data: {
        text: text.slice(0, 400),
        status: 'ready',
        source: 'fallback',
        provider: null,
        model: null,
        lockedUntil: null,
        workerId: null,
        lastError: errorMessage ? errorMessage.slice(0, 500) : null,
      },
    });
    if (updated.count === 0) return null;

    const row = await this.prisma.commentary.findUnique({ where: { id } });
    return row ? toCommentaryItem(row) : null;
  }

  async scheduleRetry(
    id: string,
    attempts: number,
    nextAttemptAt: Date,
    errorMessage: string,
  ): Promise<void> {
    await this.prisma.commentary.updateMany({
      where: { id, status: 'pending' },
      data: {
        attempts,
        nextAttemptAt,
        lockedUntil: null,
        workerId: null,
        lastError: errorMessage.slice(0, 500),
      },
    });
  }

  async markFailed(id: string, attempts: number, errorMessage: string): Promise<void> {
    await this.prisma.commentary.updateMany({
      where: { id, status: 'pending' },
      data: {
        status: 'failed',
        source: 'failed',
        attempts,
        lockedUntil: null,
        workerId: null,
        lastError: errorMessage.slice(0, 500),
      },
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
    return rows.reverse().map((row) => toCommentaryItem(row));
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
  readonly workerId?: string;
  readonly leaseMs?: number;
  readonly viewerPresence?: MatchViewerPresence | undefined;
  readonly backfillLimit?: number;
  readonly maxPendingAgeMs?: number;
  readonly primaryProvider?: CommentaryProviderName | undefined;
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
  private readonly workerId: string;
  private readonly leaseMs: number;
  private readonly viewerPresence: MatchViewerPresence | undefined;
  private readonly backfillLimit: number;
  private readonly maxPendingAgeMs: number;
  private readonly configuredPrimaryProvider: CommentaryProviderName;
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
    this.workerId = options.workerId ?? `comm-worker-${randomUUID().slice(0, 8)}`;
    this.leaseMs = options.leaseMs ?? 30_000;
    this.viewerPresence = options.viewerPresence;
    this.backfillLimit = Math.max(1, options.backfillLimit ?? 3);
    this.maxPendingAgeMs = Math.max(10_000, options.maxPendingAgeMs ?? 120_000);
    this.provider = isCommentaryProvider(providerOrGemini)
      ? providerOrGemini
      : providerOrGemini instanceof GeminiClient
        ? new GeminiCommentaryProvider(providerOrGemini)
        : null;
    this.configuredPrimaryProvider = options.primaryProvider ?? this.provider?.name ?? 'gemini';
    this.statusState = this.provider?.isConfigured ? 'idle' : 'unconfigured';
    this.statusMessage = this.provider?.isConfigured
      ? null
      : `AI commentary provider (${this.provider?.name ?? 'none'}) is not configured.`;
  }

  getStatus(): CommentaryStatusSummary {
    if (this.provider?.getStatusSummary) {
      const summary = this.provider.getStatusSummary();
      return {
        ...summary,
        primaryProvider: summary.primaryProvider ?? this.configuredPrimaryProvider,
      };
    }

    const providerName = this.provider?.name ?? this.configuredPrimaryProvider;
    if (!this.provider?.isConfigured) {
      return {
        provider: providerName,
        primaryProvider: this.configuredPrimaryProvider,
        state: 'unconfigured',
        retryAt: null,
        message:
          this.statusMessage ?? `AI commentary provider (${providerName}) is not configured.`,
        providers: {
          gemini: providerName === 'gemini' ? 'unconfigured' : 'unconfigured',
          groq: providerName === 'groq' ? 'unconfigured' : 'unconfigured',
        },
      };
    }

    const now = Date.now();
    const retryAt =
      this.cooldownUntilMs > now ? new Date(this.cooldownUntilMs).toISOString() : null;
    const state: CommentaryProviderState = this.processing
      ? 'generating'
      : this.cooldownUntilMs > now && this.statusState === 'quota_paused'
        ? 'quota_paused'
        : this.cooldownUntilMs > now && this.statusState === 'error'
          ? 'error'
          : this.statusState;

    return {
      provider: providerName,
      primaryProvider: this.configuredPrimaryProvider,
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
    const primaryProvider = summary.primaryProvider ?? this.configuredPrimaryProvider;
    const providers = summary.providers ?? {
      gemini: summary.provider === 'gemini' ? 'ok' : 'unconfigured',
      groq: summary.provider === 'groq' ? 'ok' : 'unconfigured',
    };
    const key = `${matchId}:${primaryProvider}:${summary.provider}:${summary.state}:${providers.gemini}:${providers.groq}:${summary.retryAt ?? ''}`;
    if (key === this.lastBroadcastStatusKey) return;
    this.lastBroadcastStatusKey = key;

    const event: CommentaryStatusEvent = {
      type: 'commentary_status',
      matchId,
      provider: summary.provider,
      primaryProvider,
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

  /**
   * Called asynchronously when a WebSocket viewer joins a match. Triggers a bounded,
   * newest-first pass over recent pending commentary jobs without blocking WS replay.
   */
  onViewerConnected(_matchId: string): void {
    if (!this.provider?.isConfigured) return;
    void this.processPending({ limit: this.backfillLimit }).catch((error: unknown) => {
      console.warn(
        '[commentary-worker] Backfill pass skipped:',
        error instanceof Error ? error.message : 'Unknown error',
      );
    });
  }

  async processPending(
    runOptions: { readonly limit?: number } = {},
  ): Promise<{ readonly completed: number; readonly retried: number }> {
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
    const effectiveLimit = Math.max(
      1,
      Math.min(this.batchSize, runOptions.limit ?? this.batchSize),
    );

    try {
      do {
        this.needsRepass = false;

        // Expire old pending balls so stale zero-viewer deliveries never burn quota
        // or silently appear as live AI commentary when viewers later connect.
        if (this.repo.expireStalePending) {
          await this.repo.expireStalePending(this.maxPendingAgeMs).catch(() => undefined);
        }

        // Viewer-aware AI gating using distributed presence (never process-local metrics).
        let activeMatchIds: string[] | undefined;
        if (this.viewerPresence) {
          activeMatchIds = await this.viewerPresence.getActiveMatchIds();
          if (activeMatchIds.length === 0) {
            break;
          }
        }

        const jobs = this.repo.claimPendingJobs
          ? await this.repo.claimPendingJobs({
              limit: effectiveLimit,
              workerId: this.workerId,
              leaseMs: this.leaseMs,
              matchIds: activeMatchIds,
              maxAgeMs: this.maxPendingAgeMs,
              prioritizeLatest: true,
            })
          : await this.repo.fetchPendingJobs(effectiveLimit);

        for (const job of jobs) {
          if (this.cooldownUntilMs > Date.now()) {
            break;
          }
          if (activeMatchIds && !activeMatchIds.includes(job.matchId)) {
            await this.repo
              .scheduleRetry(job.id, job.attempts, new Date(), 'Deferred: no active viewers.')
              .catch(() => undefined);
            continue;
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

            const providerName = this.provider.name;
            const providerModel = this.provider.model ?? null;
            const saved = this.repo.markAiGenerated
              ? await this.repo.markAiGenerated(job.id, cleaned, {
                  provider: providerName,
                  model: providerModel,
                })
              : await this.repo.markReady(job.id, cleaned, {
                  source: 'ai_generated',
                  provider: providerName,
                  model: providerModel,
                });
            this.cooldownUntilMs = 0;
            if (this.provider.getStatusSummary) {
              const summaryAfter = this.getStatus();
              this.statusState = summaryAfter.state;
              this.statusMessage = summaryAfter.message;
            } else {
              this.statusState = this.provider.name === 'groq' ? 'groq_active' : 'gemini_active';
              this.statusMessage = null;
            }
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
                  source: saved.source ?? 'ai_generated',
                  provider: saved.provider ?? providerName,
                  model: saved.model ?? providerModel,
                  createdAt: saved.createdAt,
                };
                void this.eventBus.publishEvent(job.matchId, event).catch(() => undefined);
              }
            }
          } catch (error) {
            const msg = error instanceof Error ? error.message : 'Commentary generation error';
            const kind = error instanceof CommentaryProviderError ? error.kind : 'provider_error';
            const retryAfterMs =
              error instanceof CommentaryProviderError ? error.retryAfterMs : null;
            const retryable = error instanceof CommentaryProviderError ? error.retryable : true;

            if (kind === 'quota_exhausted') {
              const pauseMs = Math.min(Math.max(retryAfterMs ?? 15 * 60_000, 60_000), 60 * 60_000);
              this.cooldownUntilMs = Date.now() + pauseMs;
              const summary = this.getStatus();
              this.statusState =
                summary.state === 'limit_reached' ? 'limit_reached' : 'quota_paused';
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
              this.statusState =
                summary.state === 'limit_reached' ? 'limit_reached' : 'quota_paused';
              this.statusMessage =
                summary.message ??
                `${this.provider.name.toUpperCase()} rate limit reached. Retrying shortly.`;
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
