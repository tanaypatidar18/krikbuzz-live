import {
  apiErrorResponseSchema,
  chatHistoryResponseSchema,
  chatMessageItemSchema,
  type ChatHistoryResponse,
  type ChatMessageItem,
} from '@krikbuzz/shared';
import { getApiBaseUrl } from './matches';

export class ChatApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly category?: string | undefined;
  public readonly retryAfterSeconds?: number | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    extras?: { readonly category?: string; readonly retryAfterSeconds?: number },
  ) {
    super(message);
    this.name = 'ChatApiError';
    this.status = status;
    this.code = code;
    this.category = extras?.category;
    this.retryAfterSeconds = extras?.retryAfterSeconds;
  }
}

async function toChatError(response: Response): Promise<ChatApiError> {
  try {
    const json: unknown = await response.json();
    const parsed = apiErrorResponseSchema.safeParse(json);
    if (parsed.success) {
      const details = parsed.data.error.details as
        { category?: string; retryAfterSeconds?: number } | undefined;
      return new ChatApiError(response.status, parsed.data.error.code, parsed.data.error.message, {
        ...(details?.category ? { category: details.category } : {}),
        ...(typeof details?.retryAfterSeconds === 'number'
          ? { retryAfterSeconds: details.retryAfterSeconds }
          : {}),
      });
    }
  } catch {
    // Non-JSON response body
  }
  return new ChatApiError(
    response.status,
    'CHAT_REQUEST_FAILED',
    'Unable to process chat request. Please try again.',
  );
}

export async function fetchChatHistoryApi(
  matchId: string,
  options: {
    readonly limit?: number;
    readonly cursor?: string;
    readonly signal?: AbortSignal;
  } = {},
): Promise<ChatHistoryResponse> {
  const params = new URLSearchParams();
  if (options.limit) params.set('limit', String(options.limit));
  if (options.cursor) params.set('cursor', options.cursor);
  const qs = params.toString();

  const init: RequestInit = { method: 'GET', cache: 'no-store' };
  if (options.signal) init.signal = options.signal;

  const response = await fetch(
    `${getApiBaseUrl()}/api/matches/${encodeURIComponent(matchId)}/chat${qs ? `?${qs}` : ''}`,
    init,
  );
  if (!response.ok) throw await toChatError(response);
  const raw: unknown = await response.json();
  return chatHistoryResponseSchema.parse(raw);
}

export async function sendChatMessageApi(
  matchId: string,
  text: string,
): Promise<{ readonly message: ChatMessageItem }> {
  const response = await fetch(
    `${getApiBaseUrl()}/api/matches/${encodeURIComponent(matchId)}/chat`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ text }),
    },
  );
  if (!response.ok) throw await toChatError(response);
  const raw = (await response.json()) as { message: unknown };
  return {
    message: chatMessageItemSchema.parse(raw.message),
  };
}
