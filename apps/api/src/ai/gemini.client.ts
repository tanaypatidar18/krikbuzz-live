import type { z } from 'zod';
import { isConfiguredGeminiKey } from '../chat/chat.moderation.js';

export { isConfiguredGeminiKey };

export class GeminiProviderError extends Error {
  public readonly retryable: boolean;

  constructor(message: string, retryable = true) {
    super(message);
    this.name = 'GeminiProviderError';
    this.retryable = retryable;
  }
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

      if (response.status === 429 || response.status >= 500) {
        lastError = new GeminiProviderError(
          `Gemini provider returned transient HTTP ${response.status}.`,
          true,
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
