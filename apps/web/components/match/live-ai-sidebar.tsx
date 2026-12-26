'use client';

import { useCallback, useEffect, useState } from 'react';
import { Sparkles, Trophy } from 'lucide-react';
import type {
  CommentaryEvent,
  CommentaryItem,
  CommentaryStatusEvent,
  CommentaryStatusSummary,
  InningsSummary,
  ProviderHealthStatus,
} from '@krikbuzz/shared';
import { useMatchRealtimeEvents } from '@/hooks/use-match-realtime-events';
import { fetchCommentaryFeedApi, fetchInningsSummariesApi } from '@/lib/api/ai';
import { Card, CardContent, CardHeader, EmptyState, StatusBadge } from '@/components/ui';
import { CommentaryPanel } from './commentary-panel';
import { DEMO_MATCH_DATA } from '@/data/mock/match';

export function LiveAiSidebar({
  matchId,
  hasLiveData,
  isOfflineCached = false,
}: {
  readonly matchId: string;
  readonly hasLiveData: boolean;
  readonly isOfflineCached?: boolean;
}) {
  const [items, setItems] = useState<readonly CommentaryItem[]>([]);
  const [summaries, setSummaries] = useState<readonly InningsSummary[]>([]);
  const [providerStatus, setProviderStatus] = useState<CommentaryStatusSummary | null>(null);
  const [loading, setLoading] = useState(true);

  const loadAll = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const [commFeed, sum] = await Promise.all([
          fetchCommentaryFeedApi(matchId, signal),
          fetchInningsSummariesApi(matchId, signal),
        ]);
        setItems(commFeed.commentary);
        setProviderStatus(commFeed.status);
        setSummaries(sum);
      } catch {
        // Keep honest empty/offline state on failure.
      } finally {
        setLoading(false);
      }
    },
    [matchId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => controller.abort();
  }, [loadAll]);

  const handleCommentaryEvent = useCallback((event: CommentaryEvent) => {
    setItems((prev) => {
      const nextItem: CommentaryItem = {
        id: event.commentaryId,
        ballId: `${event.matchId}-${event.seq}`,
        seq: event.seq,
        text: event.text,
        status: 'ready' as const,
        ...(event.source !== undefined ? { source: event.source } : {}),
        ...(event.provider !== undefined ? { provider: event.provider } : {}),
        ...(event.model !== undefined ? { model: event.model } : {}),
        createdAt: event.createdAt,
      };
      const existingIdx = prev.findIndex((i) => i.seq === event.seq || i.id === event.commentaryId);
      if (existingIdx >= 0) {
        const existing = prev[existingIdx];
        // Allow in-place fallback -> ai_generated upgrade without creating duplicates.
        if (existing?.source === 'fallback' && nextItem.source === 'ai_generated') {
          const updated = [...prev];
          updated[existingIdx] = nextItem;
          return updated;
        }
        return prev;
      }
      return [...prev, nextItem].sort((a, b) => a.seq - b.seq);
    });
    setProviderStatus((prev) =>
      prev ? { ...prev, state: 'live', retryAt: null, message: null } : prev,
    );
  }, []);

  const handleCommentaryStatusEvent = useCallback((event: CommentaryStatusEvent) => {
    setProviderStatus({
      provider: event.provider,
      ...(event.primaryProvider !== undefined ? { primaryProvider: event.primaryProvider } : {}),
      state: event.state,
      retryAt: event.retryAt,
      message: event.message,
      providers: event.providers,
    });
  }, []);

  useMatchRealtimeEvents({
    matchId,
    onCommentary: handleCommentaryEvent,
    onCommentaryStatus: handleCommentaryStatusEvent,
    onReconnect: () => loadAll(),
  });

  if (isOfflineCached) {
    return (
      <Card>
        <CardHeader
          title="AI Commentary"
          description="Live commentary pauses while offline"
          action={<StatusBadge tone="warning">Offline</StatusBadge>}
        />
        <CardContent>
          <EmptyState
            title="AI commentary unavailable offline"
            description="Reconnect to resume live Gemini commentary and innings highlights for this match."
          />
        </CardContent>
      </Card>
    );
  }

  if (!hasLiveData) {
    return <CommentaryPanel entries={DEMO_MATCH_DATA.aiCommentary} />;
  }

  const formatHealthLabel = (name: string, health: ProviderHealthStatus | undefined): string => {
    if (health === 'quota_exhausted' || health === 'rate_limited')
      return `${name}: Quota Exhausted`;
    if (health === 'recovering') return `${name}: Recovering`;
    if (health === 'error') return `${name}: Unavailable`;
    if (health === 'unconfigured') return `${name}: Not Configured`;
    return `${name}: Ready`;
  };

  const badgeMeta = (() => {
    const state = providerStatus?.state;
    if (state === 'limit_reached' || state === 'quota_paused') {
      return { tone: 'warning' as const, label: 'AI Commentary Limit Reached' };
    }
    if (state === 'recovering') {
      return { tone: 'warning' as const, label: 'AI Commentary Recovering' };
    }
    if (state === 'error' || state === 'unconfigured') {
      return { tone: 'danger' as const, label: 'AI Commentary Unavailable' };
    }
    if (state === 'groq_backup_active') {
      return { tone: 'info' as const, label: 'Groq Backup Active' };
    }
    if (state === 'groq_active') {
      return { tone: 'live' as const, label: 'Groq Active' };
    }
    if (state === 'gemini_backup_active') {
      return { tone: 'info' as const, label: 'Gemini Backup Active' };
    }
    if (state === 'gemini_active' || state === 'live' || items.length > 0) {
      return { tone: 'live' as const, label: 'Gemini Active' };
    }
    return { tone: 'neutral' as const, label: 'Generating' };
  })();

  const isLimitReached =
    providerStatus?.state === 'limit_reached' || providerStatus?.state === 'quota_paused';
  const isUnavailable =
    providerStatus?.state === 'error' || providerStatus?.state === 'unconfigured';

  const providerLabel = (() => {
    if (!providerStatus) {
      return 'Asynchronous live ball-by-ball commentary (seq-linked)';
    }
    if (providerStatus.state === 'unconfigured') {
      return 'AI commentary provider not configured';
    }
    if (providerStatus.state === 'groq_backup_active') {
      return 'Groq backup commentary (Gemini primary on cooldown)';
    }
    if (providerStatus.state === 'gemini_backup_active') {
      return 'Gemini backup commentary (Groq primary on cooldown)';
    }
    // Use configured `primaryProvider` (never conflate with last active `provider`).
    const primary =
      providerStatus.primaryProvider ??
      (providerStatus.state === 'groq_active'
        ? 'groq'
        : providerStatus.state === 'gemini_active'
          ? 'gemini'
          : providerStatus.provider);
    return primary === 'groq'
      ? 'Groq primary · Gemini automatic backup (seq-linked)'
      : 'Gemini primary · Groq automatic backup (seq-linked)';
  })();

  const emptyStateCopy = (() => {
    if (isLimitReached) {
      return {
        title: 'AI Commentary Limit Reached',
        description:
          'Both AI providers have reached their usage limits. Live scores are still updating. AI commentary will resume automatically when service becomes available.',
      };
    }
    if (providerStatus?.state === 'recovering') {
      return {
        title: 'AI Commentary Recovering',
        description: 'Testing AI provider availability. Live scores continue updating normally.',
      };
    }
    if (isUnavailable) {
      return {
        title: 'AI Commentary Unavailable',
        description:
          providerStatus?.message ??
          'AI commentary providers are temporarily unavailable. Live scores are still updating.',
      };
    }
    return {
      title: 'Generating AI commentary',
      description:
        'Commentary appears asynchronously after deliveries are persisted and processed by AI.',
    };
  })();

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="AI Commentary"
          description={providerLabel}
          action={
            <StatusBadge tone={badgeMeta.tone}>
              <span className="inline-flex items-center gap-1">
                <Sparkles className="h-3 w-3 text-accent" aria-hidden="true" />
                {badgeMeta.label}
              </span>
            </StatusBadge>
          }
        />
        <CardContent className="max-h-[420px] space-y-3 overflow-y-auto">
          {isLimitReached && items.length > 0 ? (
            <div
              role="status"
              className="space-y-2 rounded-lg border border-extra/35 bg-extra/10 p-3.5"
            >
              <p className="text-xs font-semibold text-ink-primary">AI Commentary Limit Reached</p>
              <p className="text-xs leading-relaxed text-ink-secondary">
                Both AI providers have reached their usage limits. Live scores are still updating.
                AI commentary will resume automatically when service becomes available.
              </p>
              <div className="flex flex-wrap gap-2 text-[10px] font-medium text-ink-muted">
                <span className="rounded border border-line-strong bg-elevated px-2 py-0.5">
                  {formatHealthLabel('Gemini', providerStatus?.providers?.gemini)}
                </span>
                <span className="rounded border border-line-strong bg-elevated px-2 py-0.5">
                  {formatHealthLabel('Groq', providerStatus?.providers?.groq)}
                </span>
              </div>
            </div>
          ) : null}

          {loading ? (
            <p className="text-xs text-ink-muted">Loading AI commentary...</p>
          ) : items.length === 0 ? (
            <div className="space-y-3">
              <EmptyState title={emptyStateCopy.title} description={emptyStateCopy.description} />
              {isLimitReached ? (
                <div className="flex flex-wrap justify-center gap-2 text-[10px] font-medium text-ink-muted">
                  <span className="rounded border border-line-strong bg-elevated px-2 py-0.5">
                    {formatHealthLabel('Gemini', providerStatus?.providers?.gemini)}
                  </span>
                  <span className="rounded border border-line-strong bg-elevated px-2 py-0.5">
                    {formatHealthLabel('Groq', providerStatus?.providers?.groq)}
                  </span>
                </div>
              ) : null}
            </div>
          ) : (
            [...items]
              .sort((a, b) => b.seq - a.seq)
              .map((entry) => (
                <article
                  key={entry.id}
                  className="space-y-1.5 rounded-lg border border-line bg-canvas/55 p-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-elevated px-2 py-0.5 font-mono text-[11px] font-bold text-accent tabular-nums">
                        seq #{entry.seq}
                      </span>
                      {entry.source === 'fallback' ? (
                        <span className="rounded border border-extra/35 bg-extra/10 px-1.5 py-0.5 text-[10px] font-medium text-ink-secondary">
                          Fallback
                        </span>
                      ) : entry.source === 'ai_generated' && entry.provider ? (
                        <span className="rounded border border-line-strong bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-ink-muted capitalize">
                          {entry.provider}
                        </span>
                      ) : null}
                    </div>
                    <span className="text-[10px] text-ink-muted">
                      {new Date(entry.createdAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-ink-secondary">{entry.text}</p>
                </article>
              ))
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader
          title="Innings Summary"
          description="Exactly 3 verified highlights per completed innings"
          action={<Trophy className="h-4 w-4 text-accent" aria-hidden="true" />}
        />
        <CardContent className="space-y-4">
          {summaries.length === 0 ? (
            <p className="text-xs text-ink-muted">
              Summaries are generated automatically once an innings completes.
            </p>
          ) : (
            summaries.map((sum) => (
              <div key={sum.id} className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-ink-primary">
                    Innings {sum.inningsNumber}
                  </p>
                  <StatusBadge tone="neutral">{sum.generatedBy}</StatusBadge>
                </div>
                <ol className="space-y-2">
                  {sum.highlights.map((h, idx) => (
                    <li
                      key={`${sum.id}-${idx}`}
                      className="rounded-lg border border-line bg-canvas/55 p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-ink-primary">
                          {idx + 1}. {h.title}
                        </span>
                        <span className="font-mono text-[10px] text-ink-muted tabular-nums">
                          seq #{h.seq}
                        </span>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                        {h.description}
                      </p>
                      {h.player ? (
                        <p className="mt-1 text-[10px] font-medium text-accent">{h.player}</p>
                      ) : null}
                    </li>
                  ))}
                </ol>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}
