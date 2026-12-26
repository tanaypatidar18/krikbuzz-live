import type {
  CommentaryProviderState,
  CommentaryStatusSummary,
  ProviderHealthStatus,
} from '@krikbuzz/shared';
import type { ApiEnv } from '../config/env.js';
import { GeminiProviderError, type GeminiClient } from './gemini.client.js';

export type CommentaryProviderName = 'gemini' | 'groq';

export type CommentaryProviderErrorKind =
  | 'rate_limit'
  | 'quota_exhausted'
  | 'auth'
  | 'provider_error'
  | 'timeout'
  | 'invalid_response'
  | 'unconfigured';

export class CommentaryProviderError extends Error {
  public readonly kind: CommentaryProviderErrorKind;
  public readonly retryable: boolean;
  public readonly retryAfterMs: number | null;
  public readonly statusCode: number | null;

  constructor(params: {
    readonly message: string;
    readonly kind: CommentaryProviderErrorKind;
    readonly retryable: boolean;
    readonly retryAfterMs?: number | null | undefined;
    readonly statusCode?: number | null | undefined;
  }) {
    super(params.message);
    this.name = 'CommentaryProviderError';
    this.kind = params.kind;
    this.retryable = params.retryable;
    this.retryAfterMs = params.retryAfterMs ?? null;
    this.statusCode = params.statusCode ?? null;
  }
}

export interface CommentaryGenerateParams {
  readonly systemInstruction: string;
  readonly userPrompt: string;
  readonly maxOutputTokens?: number | undefined;
  readonly temperature?: number | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface CommentaryProvider {
  readonly name: CommentaryProviderName;
  readonly model: string;
  readonly isConfigured: boolean;
  generateCommentary(params: CommentaryGenerateParams): Promise<string>;
  getStatusSummary?(): CommentaryStatusSummary;
}

export function isConfiguredGroqKey(apiKey: string | undefined): apiKey is string {
  if (!apiKey) return false;
  const trimmed = apiKey.trim();
  return !/change_me|placeholder/i.test(trimmed) && trimmed.length >= 20;
}

/**
 * Parses duration strings such as Groq's `x-ratelimit-reset-*` ("2m59.56s", "7.66s", "1h2m")
 * or Google's "Please retry in 42m34.5s".
 */
export function parseDurationMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Numeric seconds (standard HTTP Retry-After)
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : null;
  }

  // Compound h/m/s duration
  const matches = trimmed.matchAll(/(\d+(?:\.\d+)?)\s*(ms|h|m|s)/gi);
  let totalMs = 0;
  let found = false;
  for (const m of matches) {
    const value = Number(m[1]);
    const unit = (m[2] ?? '').toLowerCase();
    if (!Number.isFinite(value)) continue;
    found = true;
    if (unit === 'ms') totalMs += value;
    else if (unit === 's') totalMs += value * 1000;
    else if (unit === 'm') totalMs += value * 60_000;
    else if (unit === 'h') totalMs += value * 3_600_000;
  }
  if (found && totalMs > 0) return Math.round(totalMs);

  // HTTP-date fallback
  const asDate = Date.parse(trimmed);
  if (Number.isFinite(asDate)) {
    return Math.max(0, asDate - Date.now());
  }
  return null;
}

export function isDailyQuotaErrorMessage(message: string): boolean {
  return /per[\s_-]*day|daily|rpd|tpd|free_tier_requests|requests per day|tokens per day/i.test(
    message,
  );
}

/**
 * Adapter wrapping the existing `GeminiClient` without modifying Ask the Match,
 * Innings Summary, or Fan Chat moderation.
 */
export class GeminiCommentaryProvider implements CommentaryProvider {
  public readonly name = 'gemini' as const;

  constructor(private readonly client: GeminiClient | null) {}

  get model(): string {
    return this.client?.model ?? 'gemini-3.5-flash-lite';
  }

  get isConfigured(): boolean {
    return Boolean(this.client?.isConfigured);
  }

  async generateCommentary(params: CommentaryGenerateParams): Promise<string> {
    if (!this.client?.isConfigured) {
      throw new CommentaryProviderError({
        message: 'Gemini API key is not configured.',
        kind: 'unconfigured',
        retryable: false,
      });
    }

    try {
      return await this.client.generateText({
        systemInstruction: params.systemInstruction,
        userPrompt: params.userPrompt,
        maxOutputTokens: params.maxOutputTokens ?? 280,
        temperature: params.temperature ?? 0.4,
        ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
      });
    } catch (error) {
      if (error instanceof GeminiProviderError) {
        if (error.kind === 'quota_exhausted') {
          throw new CommentaryProviderError({
            message: error.message,
            kind: 'quota_exhausted',
            retryable: true,
            retryAfterMs: error.retryAfterMs,
            statusCode: 429,
          });
        }
        if (error.kind === 'rate_limit') {
          throw new CommentaryProviderError({
            message: error.message,
            kind: 'rate_limit',
            retryable: true,
            retryAfterMs: error.retryAfterMs,
            statusCode: 429,
          });
        }
        if (error.kind === 'auth') {
          throw new CommentaryProviderError({
            message: error.message,
            kind: 'auth',
            retryable: false,
          });
        }
        throw new CommentaryProviderError({
          message: error.message,
          kind: error.retryable ? 'provider_error' : 'invalid_response',
          retryable: error.retryable,
        });
      }
      throw new CommentaryProviderError({
        message: error instanceof Error ? error.message : 'Gemini commentary error.',
        kind: 'provider_error',
        retryable: true,
      });
    }
  }
}

export interface GroqCommentaryProviderOptions {
  readonly apiKey: string;
  readonly model?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly fetchFn?: typeof fetch | undefined;
  readonly baseUrl?: string | undefined;
}

function extractGroqMessageText(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const first = choices[0] as { message?: { content?: unknown } } | undefined;
  const content = first?.message?.content;
  return typeof content === 'string' && content.trim().length > 0 ? content.trim() : null;
}

function extractGroqErrorMessage(rawText: string): string {
  try {
    const json = JSON.parse(rawText) as { error?: { message?: unknown } };
    if (typeof json.error?.message === 'string') {
      return json.error.message;
    }
  } catch {
    // Non-JSON error response
  }
  return '';
}

/**
 * Server-side Groq Chat Completions commentary provider (OpenAI-compatible REST API).
 * Official active default model: `openai/gpt-oss-20b` (replacement for deprecated `llama-3.1-8b-instant`).
 * Never logs or exposes `GROQ_API_KEY`.
 */
export class GroqCommentaryProvider implements CommentaryProvider {
  public readonly name = 'groq' as const;
  public readonly model: string;
  private readonly defaultTimeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly endpoint: string;

  constructor(private readonly options: GroqCommentaryProviderOptions) {
    this.model = options.model?.trim() || 'openai/gpt-oss-20b';
    this.defaultTimeoutMs = options.timeoutMs ?? 8000;
    this.fetchFn = options.fetchFn ?? fetch;
    const base = (options.baseUrl ?? 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
    this.endpoint = `${base}/chat/completions`;
  }

  get isConfigured(): boolean {
    return isConfiguredGroqKey(this.options.apiKey);
  }

  async generateCommentary(params: CommentaryGenerateParams): Promise<string> {
    if (!this.isConfigured) {
      throw new CommentaryProviderError({
        message: 'Groq API key is not configured.',
        kind: 'unconfigured',
        retryable: false,
      });
    }

    const timeoutMs = params.timeoutMs ?? this.defaultTimeoutMs;
    let response: Response;
    try {
      response = await this.fetchFn(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.options.apiKey}`,
        },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model: this.model,
          messages: [
            { role: 'system', content: params.systemInstruction },
            { role: 'user', content: params.userPrompt },
          ],
          temperature: params.temperature ?? 0.4,
          max_completion_tokens: Math.max(params.maxOutputTokens ?? 280, 600),
          ...(this.model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}),
        }),
      });
    } catch (error) {
      const isTimeout = error instanceof Error && /timeout|abort/i.test(error.name + error.message);
      throw new CommentaryProviderError({
        message: isTimeout ? 'Groq request timed out.' : 'Groq network request failed.',
        kind: isTimeout ? 'timeout' : 'provider_error',
        retryable: true,
      });
    }

    if (response.status === 401 || response.status === 403) {
      throw new CommentaryProviderError({
        message: `Groq authentication failed (HTTP ${response.status}). Check GROQ_API_KEY configuration.`,
        kind: 'auth',
        retryable: false,
        statusCode: response.status,
      });
    }

    if (response.status === 429) {
      let bodyText = '';
      try {
        bodyText = await response.text();
      } catch {
        // ignore body read error
      }
      const providerMsg = extractGroqErrorMessage(bodyText);
      const retryAfterHeader =
        parseDurationMs(response.headers.get('retry-after')) ??
        parseDurationMs(response.headers.get('x-ratelimit-reset-requests')) ??
        parseDurationMs(response.headers.get('x-ratelimit-reset-tokens'));
      const remainingReqHeader = response.headers.get('x-ratelimit-remaining-requests');
      const dailyExhausted =
        remainingReqHeader === '0' || isDailyQuotaErrorMessage(providerMsg || bodyText);

      throw new CommentaryProviderError({
        message: dailyExhausted
          ? 'Groq daily quota exhausted (HTTP 429).'
          : 'Groq rate limit reached (HTTP 429).',
        kind: dailyExhausted ? 'quota_exhausted' : 'rate_limit',
        retryable: true,
        retryAfterMs: retryAfterHeader ?? (dailyExhausted ? 15 * 60_000 : 10_000),
        statusCode: 429,
      });
    }

    if (response.status >= 500) {
      throw new CommentaryProviderError({
        message: `Groq provider returned HTTP ${response.status}.`,
        kind: 'provider_error',
        retryable: true,
        statusCode: response.status,
      });
    }

    if (!response.ok) {
      throw new CommentaryProviderError({
        message: `Groq provider returned HTTP ${response.status}.`,
        kind: 'invalid_response',
        retryable: false,
        statusCode: response.status,
      });
    }

    let rawJson: unknown;
    try {
      rawJson = await response.json();
    } catch {
      throw new CommentaryProviderError({
        message: 'Groq response was not valid JSON.',
        kind: 'invalid_response',
        retryable: true,
      });
    }

    const text = extractGroqMessageText(rawJson);
    if (!text) {
      throw new CommentaryProviderError({
        message: 'Groq returned an empty commentary response.',
        kind: 'invalid_response',
        retryable: true,
      });
    }

    return text;
  }
}

interface ProviderSlot {
  readonly provider: CommentaryProvider;
  health: ProviderHealthStatus;
  cooldownUntilMs: number;
  consecutiveFailures: number;
  recoveryInFlight: boolean;
  lastErrorKind: CommentaryProviderErrorKind | null;
}

export interface FallbackProviderOptions {
  readonly rateLimitCooldownMs?: number | undefined;
  readonly quotaCooldownMs?: number | undefined;
  readonly transientCooldownMs?: number | undefined;
  readonly authCooldownMs?: number | undefined;
  readonly maxCooldownMs?: number | undefined;
  readonly nowFn?: (() => number) | undefined;
}

const FAILOVER_ELIGIBLE_KINDS = new Set<CommentaryProviderErrorKind>([
  'quota_exhausted',
  'rate_limit',
  'provider_error',
  'timeout',
  'auth',
  'unconfigured',
]);

/**
 * Production-quality primary/backup orchestrator:
 *   1. Gemini = PRIMARY
 *   2. Groq   = AUTOMATIC BACKUP
 *
 * - Immediately fails over to Groq on Gemini 429 / RESOURCE_EXHAUSTED / rate limit / transient outage.
 * - Never switches on bad-request / invalid-response programming errors.
 * - Maintains independent per-provider cooldowns and exponential backoff.
 * - Runs at most ONE recovery probe per provider at a time when cooldown expires.
 * - Automatically restores Gemini as primary after its recovery probe succeeds.
 * - Never fabricates commentary when both providers are exhausted.
 */
export class FallbackCommentaryProvider implements CommentaryProvider {
  private readonly primary: ProviderSlot;
  private readonly backup: ProviderSlot;
  private readonly rateLimitCooldownMs: number;
  private readonly quotaCooldownMs: number;
  private readonly transientCooldownMs: number;
  private readonly authCooldownMs: number;
  private readonly maxCooldownMs: number;
  private readonly nowFn: () => number;
  private lastActiveName: CommentaryProviderName = 'gemini';
  private overallState: CommentaryProviderState = 'idle';

  constructor(
    primaryProvider: CommentaryProvider,
    backupProvider: CommentaryProvider,
    options: FallbackProviderOptions = {},
  ) {
    this.rateLimitCooldownMs = options.rateLimitCooldownMs ?? 15_000;
    this.quotaCooldownMs = options.quotaCooldownMs ?? 15 * 60_000;
    this.transientCooldownMs = options.transientCooldownMs ?? 30_000;
    this.authCooldownMs = options.authCooldownMs ?? 10 * 60_000;
    this.maxCooldownMs = options.maxCooldownMs ?? 60 * 60_000;
    this.nowFn = options.nowFn ?? (() => Date.now());

    this.lastActiveName = primaryProvider.name;
    this.primary = {
      provider: primaryProvider,
      health: primaryProvider.isConfigured ? 'ok' : 'unconfigured',
      cooldownUntilMs: 0,
      consecutiveFailures: 0,
      recoveryInFlight: false,
      lastErrorKind: primaryProvider.isConfigured ? null : 'unconfigured',
    };
    this.backup = {
      provider: backupProvider,
      health: backupProvider.isConfigured ? 'ok' : 'unconfigured',
      cooldownUntilMs: 0,
      consecutiveFailures: 0,
      recoveryInFlight: false,
      lastErrorKind: backupProvider.isConfigured ? null : 'unconfigured',
    };
    if (!primaryProvider.isConfigured && !backupProvider.isConfigured) {
      this.overallState = 'unconfigured';
    }
  }

  get name(): CommentaryProviderName {
    return this.lastActiveName;
  }

  get model(): string {
    return this.lastActiveName === this.backup.provider.name
      ? this.backup.provider.model
      : this.primary.provider.model;
  }

  get isConfigured(): boolean {
    return this.primary.provider.isConfigured || this.backup.provider.isConfigured;
  }

  private getSlotHealthForDisplay(slot: ProviderSlot, now: number): ProviderHealthStatus {
    if (!slot.provider.isConfigured) return 'unconfigured';
    if (slot.recoveryInFlight) return 'recovering';
    if (slot.cooldownUntilMs > now) {
      if (slot.lastErrorKind === 'quota_exhausted') return 'quota_exhausted';
      if (slot.lastErrorKind === 'rate_limit') return 'rate_limited';
      return 'error';
    }
    if (
      slot.health === 'quota_exhausted' ||
      slot.health === 'rate_limited' ||
      slot.health === 'error'
    ) {
      return 'recovering';
    }
    return 'ok';
  }

  getStatusSummary(): CommentaryStatusSummary {
    const now = this.nowFn();
    const geminiSlot = this.primary.provider.name === 'gemini' ? this.primary : this.backup;
    const groqSlot = this.primary.provider.name === 'groq' ? this.primary : this.backup;
    const geminiHealth = this.getSlotHealthForDisplay(geminiSlot, now);
    const groqHealth = this.getSlotHealthForDisplay(groqSlot, now);

    const activeCooldowns = [this.primary, this.backup]
      .filter((s) => s.provider.isConfigured && s.cooldownUntilMs > now)
      .map((s) => s.cooldownUntilMs);
    const earliestRetryAt =
      activeCooldowns.length > 0 ? new Date(Math.min(...activeCooldowns)).toISOString() : null;

    if (!this.isConfigured) {
      return {
        provider: this.primary.provider.name,
        primaryProvider: this.primary.provider.name,
        state: 'unconfigured',
        retryAt: null,
        message: 'No AI commentary provider is configured.',
        providers: { gemini: geminiHealth, groq: groqHealth },
      };
    }

    const primaryBlocked = this.primary.provider.isConfigured && this.primary.cooldownUntilMs > now;
    const backupBlocked = this.backup.provider.isConfigured && this.backup.cooldownUntilMs > now;
    const allConfiguredBlocked =
      (!this.primary.provider.isConfigured || primaryBlocked) &&
      (!this.backup.provider.isConfigured || backupBlocked);

    if (allConfiguredBlocked) {
      const bothQuota =
        (this.primary.provider.isConfigured
          ? this.primary.lastErrorKind === 'quota_exhausted' ||
            this.primary.lastErrorKind === 'rate_limit'
          : true) &&
        (this.backup.provider.isConfigured
          ? this.backup.lastErrorKind === 'quota_exhausted' ||
            this.backup.lastErrorKind === 'rate_limit'
          : true);
      return {
        provider: this.lastActiveName,
        primaryProvider: this.primary.provider.name,
        state: bothQuota ? 'limit_reached' : 'error',
        retryAt: earliestRetryAt,
        message: bothQuota
          ? 'Both AI providers have reached their usage limits. Live scores are still updating. AI commentary will resume automatically when service becomes available.'
          : 'AI commentary providers are temporarily unavailable. Live scores are still updating.',
        providers: { gemini: geminiHealth, groq: groqHealth },
      };
    }

    if (this.primary.recoveryInFlight || this.backup.recoveryInFlight) {
      return {
        provider: this.lastActiveName,
        primaryProvider: this.primary.provider.name,
        state: 'recovering',
        retryAt: null,
        message: 'Testing AI provider recovery...',
        providers: { gemini: geminiHealth, groq: groqHealth },
      };
    }

    const primaryName = this.primary.provider.name;
    const backupName = this.backup.provider.name;
    const backupActiveState: CommentaryProviderState =
      backupName === 'groq' ? 'groq_backup_active' : 'gemini_backup_active';
    const primaryActiveState: CommentaryProviderState =
      primaryName === 'groq' ? 'groq_active' : 'gemini_active';

    if (
      this.overallState === backupActiveState ||
      (primaryBlocked && !backupBlocked && this.backup.provider.isConfigured)
    ) {
      const primaryLabel = primaryName === 'groq' ? 'Groq' : 'Gemini';
      const backupLabel = backupName === 'groq' ? 'Groq' : 'Gemini';
      return {
        provider: backupName,
        primaryProvider: primaryName,
        state: backupActiveState,
        retryAt: primaryBlocked ? new Date(this.primary.cooldownUntilMs).toISOString() : null,
        message: `${primaryLabel} temporarily unavailable. Using ${backupLabel} backup for live commentary.`,
        providers: { gemini: geminiHealth, groq: groqHealth },
      };
    }

    return {
      provider: primaryName,
      primaryProvider: primaryName,
      state: this.overallState === 'idle' ? 'idle' : primaryActiveState,
      retryAt: null,
      message: null,
      providers: { gemini: geminiHealth, groq: groqHealth },
    };
  }

  private computeCooldownMs(slot: ProviderSlot, error: CommentaryProviderError): number {
    if (error.retryAfterMs !== null && error.retryAfterMs > 0) {
      return Math.min(Math.max(error.retryAfterMs, 1_000), this.maxCooldownMs);
    }
    const base =
      error.kind === 'quota_exhausted'
        ? this.quotaCooldownMs
        : error.kind === 'rate_limit'
          ? this.rateLimitCooldownMs
          : error.kind === 'auth'
            ? this.authCooldownMs
            : this.transientCooldownMs;
    const exponent = Math.min(Math.max(0, slot.consecutiveFailures - 1), 4);
    return Math.min(base * 2 ** exponent, this.maxCooldownMs);
  }

  private recordSuccess(slot: ProviderSlot, isPrimary: boolean): void {
    slot.health = 'ok';
    slot.cooldownUntilMs = 0;
    slot.consecutiveFailures = 0;
    slot.recoveryInFlight = false;
    slot.lastErrorKind = null;
    this.lastActiveName = slot.provider.name;
    if (isPrimary) {
      this.overallState = slot.provider.name === 'groq' ? 'groq_active' : 'gemini_active';
    } else {
      this.overallState =
        slot.provider.name === 'groq' ? 'groq_backup_active' : 'gemini_backup_active';
    }
  }

  private recordFailure(slot: ProviderSlot, error: CommentaryProviderError): void {
    slot.recoveryInFlight = false;
    slot.lastErrorKind = error.kind;
    if (!FAILOVER_ELIGIBLE_KINDS.has(error.kind)) {
      return;
    }
    slot.consecutiveFailures += 1;
    const cooldownMs = this.computeCooldownMs(slot, error);
    slot.cooldownUntilMs = this.nowFn() + cooldownMs;
    slot.health =
      error.kind === 'quota_exhausted'
        ? 'quota_exhausted'
        : error.kind === 'rate_limit'
          ? 'rate_limited'
          : error.kind === 'unconfigured'
            ? 'unconfigured'
            : 'error';
  }

  private canAttemptSlot(slot: ProviderSlot, now: number): boolean {
    if (!slot.provider.isConfigured) return false;
    if (slot.cooldownUntilMs > now) return false;
    if (slot.recoveryInFlight) return false;
    return true;
  }

  async generateCommentary(params: CommentaryGenerateParams): Promise<string> {
    if (!this.isConfigured) {
      this.overallState = 'unconfigured';
      throw new CommentaryProviderError({
        message: 'No AI commentary provider is configured.',
        kind: 'unconfigured',
        retryable: false,
      });
    }

    const slots: { slot: ProviderSlot; isPrimary: boolean }[] = [
      { slot: this.primary, isPrimary: true },
      { slot: this.backup, isPrimary: false },
    ];

    let lastError: CommentaryProviderError | null = null;

    for (const { slot, isPrimary } of slots) {
      const now = this.nowFn();
      if (!this.canAttemptSlot(slot, now)) {
        continue;
      }

      const isRecoveryProbe = slot.cooldownUntilMs > 0 || slot.health !== 'ok';
      if (isRecoveryProbe) {
        slot.recoveryInFlight = true;
        slot.health = 'recovering';
      }

      try {
        const text = await slot.provider.generateCommentary(params);
        this.recordSuccess(slot, isPrimary);
        return text;
      } catch (rawError) {
        const err =
          rawError instanceof CommentaryProviderError
            ? rawError
            : new CommentaryProviderError({
                message:
                  rawError instanceof Error ? rawError.message : 'Commentary provider error.',
                kind: 'provider_error',
                retryable: true,
              });

        // Do NOT fail over on invalid request / unrelated programming errors.
        if (!FAILOVER_ELIGIBLE_KINDS.has(err.kind)) {
          slot.recoveryInFlight = false;
          throw err;
        }

        this.recordFailure(slot, err);
        lastError = err;
      }
    }

    const summary = this.getStatusSummary();
    this.overallState = summary.state;
    const retryAfterMs = summary.retryAt
      ? Math.max(1_000, Date.parse(summary.retryAt) - this.nowFn())
      : null;

    throw new CommentaryProviderError({
      message:
        summary.state === 'limit_reached'
          ? 'Both AI providers have reached their usage limits.'
          : (lastError?.message ?? 'AI commentary providers are unavailable.'),
      kind:
        summary.state === 'limit_reached'
          ? 'quota_exhausted'
          : (lastError?.kind ?? 'provider_error'),
      retryable: true,
      retryAfterMs,
    });
  }
}

export function createCommentaryProvider(
  env: Pick<ApiEnv, 'AI_COMMENTARY_PROVIDER' | 'GROQ_API_KEY' | 'GROQ_MODEL'>,
  geminiClient: GeminiClient | null,
): CommentaryProvider {
  const geminiProvider = new GeminiCommentaryProvider(geminiClient);
  const groqProvider = new GroqCommentaryProvider({
    apiKey: env.GROQ_API_KEY ?? '',
    model: env.GROQ_MODEL,
  });

  // Strictly respect AI_COMMENTARY_PROVIDER when both providers are configured.
  if (env.AI_COMMENTARY_PROVIDER === 'groq') {
    if (groqProvider.isConfigured && geminiProvider.isConfigured) {
      return new FallbackCommentaryProvider(groqProvider, geminiProvider);
    }
    if (groqProvider.isConfigured) {
      return groqProvider;
    }
    return geminiProvider;
  }

  // Default / AI_COMMENTARY_PROVIDER=gemini: Gemini primary, Groq automatic backup.
  if (groqProvider.isConfigured && geminiProvider.isConfigured) {
    return new FallbackCommentaryProvider(geminiProvider, groqProvider);
  }
  if (!geminiProvider.isConfigured && groqProvider.isConfigured) {
    return groqProvider;
  }
  return geminiProvider;
}
