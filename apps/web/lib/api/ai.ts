import {
  apiErrorResponseSchema,
  askMatchResponseSchema,
  commentaryItemSchema,
  commentaryStatusSummarySchema,
  inningsSummarySchema,
  type AskMatchResponse,
  type CommentaryItem,
  type CommentaryStatusSummary,
  type InningsSummary,
} from '@krikbuzz/shared';
import { getApiBaseUrl } from './matches';

export class AiApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'AiApiError';
    this.status = status;
    this.code = code;
  }
}

async function toAiError(response: Response): Promise<AiApiError> {
  try {
    const json: unknown = await response.json();
    const parsed = apiErrorResponseSchema.safeParse(json);
    if (parsed.success) {
      return new AiApiError(response.status, parsed.data.error.code, parsed.data.error.message);
    }
  } catch {
    // Non-JSON response
  }
  return new AiApiError(
    response.status,
    'AI_REQUEST_FAILED',
    'Unable to reach the AI assistant right now. Please try again.',
  );
}

export async function askMatchApi(matchId: string, question: string): Promise<AskMatchResponse> {
  const response = await fetch(
    `${getApiBaseUrl()}/api/matches/${encodeURIComponent(matchId)}/ask`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question }),
    },
  );
  if (!response.ok) throw await toAiError(response);
  const raw: unknown = await response.json();
  return askMatchResponseSchema.parse(raw);
}

export async function fetchCommentaryFeedApi(
  matchId: string,
  signal?: AbortSignal,
): Promise<{
  readonly commentary: CommentaryItem[];
  readonly status: CommentaryStatusSummary | null;
}> {
  const init: RequestInit = { method: 'GET', cache: 'no-store' };
  if (signal) init.signal = signal;
  const response = await fetch(
    `${getApiBaseUrl()}/api/matches/${encodeURIComponent(matchId)}/commentary`,
    init,
  );
  if (!response.ok) throw await toAiError(response);
  const raw = (await response.json()) as { commentary?: unknown[]; status?: unknown };
  const commentary = Array.isArray(raw.commentary)
    ? raw.commentary
        .map((item) => commentaryItemSchema.safeParse(item))
        .filter((res): res is { success: true; data: CommentaryItem } => res.success)
        .map((res) => res.data)
    : [];
  const parsedStatus = commentaryStatusSummarySchema.safeParse(raw.status);
  return {
    commentary,
    status: parsedStatus.success ? parsedStatus.data : null,
  };
}

export async function fetchCommentaryApi(
  matchId: string,
  signal?: AbortSignal,
): Promise<CommentaryItem[]> {
  const feed = await fetchCommentaryFeedApi(matchId, signal);
  return feed.commentary;
}

export async function fetchInningsSummariesApi(
  matchId: string,
  signal?: AbortSignal,
): Promise<InningsSummary[]> {
  const init: RequestInit = { method: 'GET', cache: 'no-store' };
  if (signal) init.signal = signal;
  const response = await fetch(
    `${getApiBaseUrl()}/api/matches/${encodeURIComponent(matchId)}/summary`,
    init,
  );
  if (!response.ok) throw await toAiError(response);
  const raw = (await response.json()) as { summaries?: unknown[] };
  if (!Array.isArray(raw.summaries)) return [];
  return raw.summaries
    .map((item) => inningsSummarySchema.safeParse(item))
    .filter((res): res is { success: true; data: InningsSummary } => res.success)
    .map((res) => res.data);
}
