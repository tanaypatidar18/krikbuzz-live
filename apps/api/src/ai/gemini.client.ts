import type { z } from 'zod';
import { isConfiguredGeminiKey } from '../chat/chat.moderation.js';

export { isConfiguredGeminiKey };

export type GeminiErrorKind = 'quota_exhausted' | 'rate_limit' | 'auth' | 'provider_error';

export class GeminiProviderError extends Error {
  public readonly retryable: boolean;
  public readonly kind: GeminiErrorKind;
  public readonly retryAfterMs: number | null;

  constructor(
    message: string,
    retryable = true,
    kind: GeminiErrorKind = 'provider_error',
    retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = 'GeminiProviderError';
    this.retryable = retryable;
    this.kind = kind;
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryDurationMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : null;
  }
  const matches = trimmed.matchAll(/(\d+(?:\.\d+)?)\s*(h|m|s)/gi);
  let totalMs = 0;
  let found = false;
  for (const m of matches) {
    const value = Number(m[1]);
    const unit = (m[2] ?? '').toLowerCase();
    if (!Number.isFinite(value)) continue;
    found = true;
    if (unit === 's') totalMs += value * 1000;
    else if (unit === 'm') totalMs += value * 60_000;
    else if (unit === 'h') totalMs += value * 3_600_000;
  }
  return found && totalMs > 0 ? Math.round(totalMs) : null;
}

export interface GeminiClientOptions {
  readonly apiKey: string;
  readonly model?: string;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
  readonly fetchFn?: typeof fetch;
}

export interface GeminiGenerateTextParams {
  readonly systemInstruction: string;
  readonly userPrompt: string;
  readonly maxOutputTokens?: number;
  readonly temperature?: number;
  readonly timeoutMs?: number;
}

export interface GeminiGenerateJsonParams<T> extends GeminiGenerateTextParams {
  readonly schema: z.ZodType<T>;
}

function extractGeminiCandidateText(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const candidates = (payload as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const first = candidates[0] as { content?: { parts?: unknown } } | undefined;
  const parts = first?.content?.parts;
  if (!Array.isArray(parts) || parts.length === 0) return null;
  const text = (parts[0] as { text?: unknown } | undefined)?.text;
  return typeof text === 'string' && text.trim().length > 0 ? text.trim() : null;
}

/**
 * Shared server-side Google Gemini REST client reused across Phase 8 AI features
 * (commentary, Ask the Match, innings summary). Never exposes API keys.
 */
export class GeminiClient {
  public readonly model: string;
  private readonly defaultTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly options: GeminiClientOptions) {
    this.model = options.model ?? 'gemini-3.5-flash-lite';
    this.defaultTimeoutMs = options.timeoutMs ?? 8000;
    this.maxRetries = Math.max(0, Math.min(3, options.maxRetries ?? 1));
    this.fetchFn = options.fetchFn ?? fetch;
  }

  get isConfigured(): boolean {
    return isConfiguredGeminiKey(this.options.apiKey);
  }

  private async requestRaw(
    params: GeminiGenerateTextParams,
    responseMimeType: 'text/plain' | 'application/json',
  ): Promise<string> {
    if (!this.isConfigured) {
      throw new GeminiProviderError('Gemini API key is not configured.', false);
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent?key=${encodeURIComponent(this.options.apiKey)}`;
    const timeoutMs = params.timeoutMs ?? this.defaultTimeoutMs;
    let lastError: GeminiProviderError = new GeminiProviderError('Gemini request failed.', true);

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      let response: Response;
      try {
        response = await this.fetchFn(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: params.systemInstruction }] },
            contents: [{ role: 'user', parts: [{ text: params.userPrompt }] }],
            generationConfig: {
              temperature: params.temperature ?? 0.3,
              maxOutputTokens: params.maxOutputTokens ?? 256,
              responseMimeType,
            },
          }),
        });
      } catch {
        lastError = new GeminiProviderError('Gemini request timed out or failed.', true);
        continue;
      }

      if (response.status === 401 || response.status === 403) {
        throw new GeminiProviderError(
          `Gemini authentication failed (HTTP ${response.status}). Check GEMINI_API_KEY configuration.`,
          false,
          'auth',
        );
      }

      if (response.status === 429) {
        let bodyText = '';
        try {
          bodyText = await response.text();
        } catch {
          // ignore body read error
        }
        const retryMatch = bodyText.match(/retry in\s+([0-9.hms]+)/i);
        const retryAfterMs =
          parseRetryDurationMs(response.headers.get('retry-after')) ??
          parseRetryDurationMs(retryMatch?.[1]);
        const isDailyQuota =
          /per[\s_-]*day|daily|free_tier_requests|RESOURCE_EXHAUSTED/i.test(bodyText) &&
          /day|daily|free_tier_requests|limit:\s*\d+/i.test(bodyText);

        if (isDailyQuota) {
          throw new GeminiProviderError(
            'Gemini daily quota exhausted (HTTP 429).',
            true,
            'quota_exhausted',
            retryAfterMs ?? 15 * 60_000,
          );
        }
        lastError = new GeminiProviderError(
          'Gemini provider returned transient HTTP 429.',
          true,
          'rate_limit',
          retryAfterMs ?? 10_000,
        );
        continue;
      }

      if (response.status >= 500) {
        lastError = new GeminiProviderError(
          `Gemini provider returned transient HTTP ${response.status}.`,
          true,
          'provider_error',
        );
        continue;
      }

      if (!response.ok) {
        throw new GeminiProviderError(`Gemini provider returned HTTP ${response.status}.`, false);
      }

      let rawJson: unknown;
      try {
        rawJson = await response.json();
      } catch {
        throw new GeminiProviderError('Gemini response was not valid JSON.', true);
      }

      const text = extractGeminiCandidateText(rawJson);
      if (!text) {
        throw new GeminiProviderError('Gemini returned an empty response.', true);
      }
      return text;
    }

    throw lastError;
  }

  async generateText(params: GeminiGenerateTextParams): Promise<string> {
    return this.requestRaw(params, 'text/plain');
  }

  async generateJson<T>(params: GeminiGenerateJsonParams<T>): Promise<T> {
    const raw = await this.requestRaw(params, 'application/json');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new GeminiProviderError('Gemini JSON output could not be parsed.', true);
    }
    const validated = params.schema.safeParse(parsed);
    if (!validated.success) {
      throw new GeminiProviderError('Gemini JSON output failed schema validation.', false);
    }
    return validated.data;
  }
}

export function sanitizeUserTag(text: string, tagName: string): string {
  const regex = new RegExp(`</?${tagName}>`, 'gi');
  return text.replace(regex, '[tag]');
}
