'use client';

import { useCallback, useEffect, useState } from 'react';
import { Sparkles, Trophy } from 'lucide-react';
import type { CommentaryEvent, CommentaryItem, InningsSummary } from '@krikbuzz/shared';
import { useMatchRealtimeEvents } from '@/hooks/use-match-realtime-events';
import { fetchCommentaryApi, fetchInningsSummariesApi } from '@/lib/api/ai';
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
  const [loading, setLoading] = useState(true);

  const loadAll = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const [comm, sum] = await Promise.all([
          fetchCommentaryApi(matchId, signal),
          fetchInningsSummariesApi(matchId, signal),
        ]);
        setItems(comm);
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
      if (prev.some((i) => i.seq === event.seq || i.id === event.commentaryId)) {
        return prev;
      }
      return [
        ...prev,
        {
          id: event.commentaryId,
          ballId: `${event.matchId}-${event.seq}`,
          seq: event.seq,
          text: event.text,
          status: 'ready' as const,
          createdAt: event.createdAt,
        },
      ].sort((a, b) => a.seq - b.seq);
    });
  }, []);

  useMatchRealtimeEvents({
    matchId,
    onCommentary: handleCommentaryEvent,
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

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="AI Commentary"
          description="Asynchronous Gemini ball-by-ball commentary (seq-linked)"
          action={
            <StatusBadge tone={items.length > 0 ? 'live' : 'neutral'}>
              <span className="inline-flex items-center gap-1">
                <Sparkles className="h-3 w-3 text-accent" aria-hidden="true" />
                {items.length > 0 ? `${items.length} Live` : 'Waiting'}
              </span>
            </StatusBadge>
          }
        />
        <CardContent className="max-h-[420px] space-y-3 overflow-y-auto">
          {loading ? (
            <p className="text-xs text-ink-muted">Loading AI commentary...</p>
          ) : items.length === 0 ? (
            <EmptyState
              title="No AI commentary yet"
              description="Commentary appears asynchronously after deliveries are persisted and processed by Gemini."
            />
          ) : (
            [...items]
              .sort((a, b) => b.seq - a.seq)
              .map((entry) => (
                <article
                  key={entry.id}
                  className="space-y-1.5 rounded-lg border border-line bg-canvas/55 p-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded bg-elevated px-2 py-0.5 font-mono text-[11px] font-bold text-accent tabular-nums">
                      seq #{entry.seq}
                    </span>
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
