'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { LogIn, RefreshCw, Send, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { ChatMessageEvent, ChatMessageItem } from '@krikbuzz/shared';
import { useMatchRealtimeEvents } from '@/hooks/use-match-realtime-events';
import { fetchCurrentUser } from '@/lib/api/auth';
import {
  ChatApiError,
  fetchChatHistoryApi,
  fetchChatParticipantApi,
  sendChatMessageApi,
} from '@/lib/api/chat';
import { cn } from '@/lib/cn';
import { ConnectionStatusBadge } from '@/components/match/connection-indicator';
import {
  Button,
  ButtonLink,
  Card,
  CardContent,
  CardHeader,
  EmptyState,
  Input,
  LoadingSkeleton,
  StatusBadge,
} from '@/components/ui';

const MATCH_ID = 'demo';
const MAX_CHAT_LENGTH = 280;

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}`.toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function mergeUniqueMessages(
  existing: readonly ChatMessageItem[],
  incoming: readonly ChatMessageItem[],
): ChatMessageItem[] {
  const byId = new Map<string, ChatMessageItem>();
  for (const msg of existing) byId.set(msg.id, msg);
  for (const msg of incoming) byId.set(msg.id, msg);
  return Array.from(byId.values()).sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id),
  );
}

export function FanZoneView() {
  const [messages, setMessages] = useState<readonly ChatMessageItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [guestLabel, setGuestLabel] = useState<string | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [draft, setDraft] = useState('');
  const [apiError, setApiError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    readonly tone: 'error' | 'warning' | 'success';
    readonly text: string;
  } | null>(null);

  const loadHistory = useCallback(async (signal?: AbortSignal) => {
    try {
      const [history, me, participant] = await Promise.all([
        fetchChatHistoryApi(MATCH_ID, { limit: 50, ...(signal ? { signal } : {}) }),
        fetchCurrentUser().catch(() => null),
        fetchChatParticipantApi(MATCH_ID, signal).catch(() => ({
          participantType: 'guest' as const,
          participantId: null,
          displayName: null,
        })),
      ]);
      setMessages((prev) => mergeUniqueMessages(prev, history.messages));
      setNextCursor(history.nextCursor);
      setHasMore(history.hasMore);
      if (me) {
        setCurrentUserId(me.id);
        setIsAuthenticated(true);
        setGuestLabel(null);
      } else {
        setCurrentUserId(participant.participantId);
        setIsAuthenticated(false);
        setGuestLabel(participant.displayName);
      }
      setApiError(null);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setApiError(
        err instanceof Error
          ? `Live chat unavailable (${err.message}). Start the backend server and retry.`
          : 'Live chat unavailable. Start the backend server and retry.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadHistory(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadHistory]);

  const handleChatEvent = useCallback((event: ChatMessageEvent) => {
    const item: ChatMessageItem = {
      id: event.id,
      matchId: event.matchId,
      userId: event.userId,
      displayName: event.displayName,
      text: event.text,
      createdAt: event.createdAt,
    };
    setMessages((prev) => mergeUniqueMessages(prev, [item]));
  }, []);

  const { connectionState, reconnectNow } = useMatchRealtimeEvents({
    matchId: MATCH_ID,
    onChatMessage: handleChatEvent,
    onReconnect: () => loadHistory(),
  });

  const handleLoadOlder = async () => {
    if (!nextCursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const older = await fetchChatHistoryApi(MATCH_ID, { limit: 50, cursor: nextCursor });
      setMessages((prev) => mergeUniqueMessages(older.messages, prev));
      setNextCursor(older.nextCursor);
      setHasMore(older.hasMore);
    } catch {
      setFeedback({ tone: 'error', text: 'Unable to load earlier messages right now.' });
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed) {
      setFeedback({ tone: 'error', text: 'Enter a message before sending.' });
      return;
    }
    if (trimmed.length > MAX_CHAT_LENGTH) {
      setFeedback({
        tone: 'error',
        text: `Message must be ${MAX_CHAT_LENGTH} characters or fewer.`,
      });
      return;
    }

    setSending(true);
    setFeedback(null);

    try {
      // No optimistic display: wait for moderation approval + DB persistence.
      const result = await sendChatMessageApi(MATCH_ID, trimmed);
      setMessages((prev) => mergeUniqueMessages(prev, [result.message]));
      if (result.participantType === 'guest') {
        setIsAuthenticated(false);
        if (result.participantId) setCurrentUserId(result.participantId);
        if (result.displayName) setGuestLabel(result.displayName);
      }
      const isFallback = result.moderation?.source === 'local_fallback';
      const asGuest =
        result.participantType === 'guest' && result.displayName ? ` as ${result.displayName}` : '';
      setDraft('');
      setFeedback({
        tone: 'success',
        text: isFallback
          ? `Message posted${asGuest} (automatic fallback moderation active).`
          : `Message approved and posted${asGuest}.`,
      });
    } catch (err) {
      if (err instanceof ChatApiError) {
        if (err.status === 401) {
          setIsAuthenticated(false);
          setFeedback({ tone: 'warning', text: 'Session expired. Please log in to chat.' });
        } else if (err.status === 422) {
          setFeedback({
            tone: 'warning',
            text: `Blocked by AI moderation${err.category ? ` (${err.category})` : ''}: ${err.message}`,
          });
        } else if (err.status === 429) {
          setFeedback({
            tone: 'warning',
            text: err.message,
          });
        } else if (err.status === 503) {
          setFeedback({
            tone: 'error',
            text: 'Moderation service is temporarily unavailable. Your message was not posted.',
          });
        } else {
          setFeedback({ tone: 'error', text: err.message });
        }
      } else {
        setFeedback({ tone: 'error', text: 'Unable to send message. Please try again.' });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
      <div className="flex flex-col gap-3 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-2">
          <p className="font-mono text-[11px] font-semibold tracking-[0.16em] text-accent uppercase">
            Fan Zone
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-ink-primary sm:text-3xl">
            Live Match Room
          </h1>
          <p className="text-sm text-ink-secondary">
            Real-time match chat moderated server-side by Gemini AI before persistence or broadcast.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <ConnectionStatusBadge state={connectionState} />
          {apiError || connectionState === 'disconnected' ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => {
                void loadHistory();
                reconnectNow();
              }}
            >
              Retry
            </Button>
          ) : null}
        </div>
      </div>

      {apiError ? (
        <Card className="border-warning/40 bg-warning/10 p-4 text-sm text-ink-primary">
          {apiError}
        </Card>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-12">
        <Card className="flex flex-col lg:col-span-8">
          <CardHeader
            title="Match Chat"
            description="Only moderation-approved messages are saved and broadcast"
            action={<StatusBadge tone="neutral">{messages.length} shown</StatusBadge>}
          />

          <div
            aria-label="Chat messages"
            aria-live="polite"
            className="max-h-[460px] min-h-[240px] flex-1 space-y-3 overflow-y-auto p-5"
          >
            {loading ? (
              <div className="space-y-3">
                {[1, 2, 3].map((slot) => (
                  <LoadingSkeleton key={slot} className="h-16 w-full" />
                ))}
              </div>
            ) : messages.length === 0 ? (
              <EmptyState
                title="No chat messages yet"
                description="No login required — share the first take on this match. Every message is checked by AI moderation."
              />
            ) : (
              <>
                {hasMore ? (
                  <div className="flex justify-center pb-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={loadingOlder}
                      onClick={() => void handleLoadOlder()}
                    >
                      {loadingOlder ? 'Loading...' : 'Load earlier messages'}
                    </Button>
                  </div>
                ) : null}

                {messages.map((msg) => {
                  const isMine = currentUserId !== null && msg.userId === currentUserId;
                  return (
                    <article
                      key={msg.id}
                      className={cn(
                        'flex items-start gap-3 rounded-lg border p-3.5',
                        isMine
                          ? 'border-accent-border bg-accent-soft/35'
                          : 'border-line bg-canvas/55',
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-line-strong bg-elevated font-mono text-xs font-bold text-ink-primary"
                      >
                        {getInitials(msg.displayName)}
                      </span>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-ink-primary">
                              {msg.displayName}
                            </span>
                            {isMine ? <StatusBadge tone="accent">You</StatusBadge> : null}
                          </div>
                          <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                            {formatTime(msg.createdAt)}
                          </span>
                        </div>
                        <p className="break-words text-sm leading-relaxed text-ink-secondary">
                          {msg.text}
                        </p>
                      </div>
                    </article>
                  );
                })}
              </>
            )}
          </div>

          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="space-y-2.5 border-t border-line bg-canvas/40 p-4"
            noValidate
          >
            {isAuthenticated === false ? (
              <div className="flex flex-col items-start justify-between gap-3 rounded-lg border border-line-strong bg-canvas/60 p-3.5 sm:flex-row sm:items-center">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone="demo">
                      {guestLabel ? `Guest: ${guestLabel}` : 'Guest Mode'}
                    </StatusBadge>
                    <span className="text-xs font-medium text-ink-primary">No login required</span>
                  </div>
                  <p className="text-xs text-ink-secondary">
                    {guestLabel
                      ? `Chatting as ${guestLabel} — your identity stays saved in this browser.`
                      : 'Send a message right away. Optional: log in to chat under your account name.'}
                  </p>
                </div>
                <ButtonLink
                  href="/login"
                  variant="secondary"
                  size="sm"
                  leftIcon={<LogIn className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  Log In (Optional)
                </ButtonLink>
              </div>
            ) : null}

            <div className="flex flex-col gap-2.5 sm:flex-row">
              <label htmlFor="fan-chat-input" className="sr-only">
                Write a chat message
              </label>
              <Input
                id="fan-chat-input"
                value={draft}
                disabled={sending}
                onChange={(event) => {
                  setDraft(event.target.value);
                  if (feedback) setFeedback(null);
                }}
                placeholder="Share your take on the match..."
                maxLength={MAX_CHAT_LENGTH}
              />
              <Button
                type="submit"
                variant="primary"
                size="md"
                disabled={sending || draft.trim().length === 0}
                leftIcon={<Send className="h-4 w-4" aria-hidden="true" />}
              >
                {sending ? 'Checking...' : 'Send'}
              </Button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              {feedback ? (
                <p
                  role="status"
                  className={cn(
                    'font-medium',
                    feedback.tone === 'error'
                      ? 'text-wicket'
                      : feedback.tone === 'warning'
                        ? 'text-extra'
                        : 'text-accent',
                  )}
                >
                  {feedback.text}
                </p>
              ) : (
                <span className="text-ink-muted">Limit: 5 messages per 10 seconds.</span>
              )}
              <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                {draft.length}/{MAX_CHAT_LENGTH}
              </span>
            </div>
          </form>
        </Card>

        <aside className="space-y-4 lg:col-span-4" aria-label="Moderation status">
          <Card>
            <CardHeader title="AI Moderation" description="Fail-closed server-side protection" />
            <CardContent className="space-y-3">
              <div className="flex items-start gap-3 rounded-lg border border-accent-border bg-accent-soft/60 p-3.5">
                <ShieldCheck
                  className="mt-0.5 h-4.5 w-4.5 shrink-0 text-accent"
                  aria-hidden="true"
                />
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-ink-primary">Pre-persistence check</p>
                  <p className="text-xs leading-relaxed text-ink-secondary">
                    Every message is reviewed by Gemini AI before it is saved to PostgreSQL or
                    broadcast to other fans.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3 rounded-lg border border-line bg-canvas/55 p-3.5">
                <ShieldAlert
                  className="mt-0.5 h-4.5 w-4.5 shrink-0 text-extra"
                  aria-hidden="true"
                />
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-ink-primary">Fail-closed policy</p>
                  <p className="text-xs leading-relaxed text-ink-muted">
                    If moderation is unavailable or times out, messages are safely held back with
                    HTTP 503 instead of bypassing safety checks.
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="p-5">
            <h2 className="text-sm font-semibold text-ink-primary">Community Guidelines</h2>
            <ul className="mt-3 space-y-2 text-xs leading-relaxed text-ink-secondary">
              <li>• Keep banter focused on cricket and tactics.</li>
              <li>• No abusive language, threats, harassment, or hate speech.</li>
              <li>• No spam links or repetitive flooding (max 5 msgs / 10s).</li>
            </ul>
          </Card>
        </aside>
      </div>
    </div>
  );
}
