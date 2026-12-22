'use client';

import { useState, type FormEvent } from 'react';
import { Send, ShieldAlert, ShieldCheck, Users } from 'lucide-react';
import { DEMO_CHAT_MESSAGES, DEMO_ONLINE_USERS_COUNT } from '@/data/mock/chat';
import type { MockChatEntry } from '@/data/mock/types';
import { cn } from '@/lib/cn';
import { DemoBanner } from '@/components/layout/demo-banner';
import { Button, Card, CardContent, CardHeader, Input, StatusBadge } from '@/components/ui';

export function FanZoneView() {
  const [messages, setMessages] = useState<readonly MockChatEntry[]>(DEMO_CHAT_MESSAGES);
  const [draft, setDraft] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed) {
      setFeedback('Enter a message before sending.');
      return;
    }

    const previewMessage: MockChatEntry = {
      id: `local-${Date.now()}`,
      authorName: 'You (Demo Preview)',
      authorInitials: 'YO',
      authorRole: 'fan',
      content: trimmed,
      timestampLabel: 'Now',
      moderationStatus: 'pending',
      moderationNote:
        'Demo preview: stored only in local state (real chat + AI moderation in Phase 7).',
    };

    setMessages((prev) => [...prev, previewMessage]);
    setDraft('');
    setFeedback('Message appended to local demo view. Real-time broadcasting connects in Phase 7.');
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
            Coastal T20 Cup · Match 14 · Moderated community thread preview.
          </p>
        </div>

        <StatusBadge tone="live" dot pulse className="py-1">
          <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            {DEMO_ONLINE_USERS_COUNT} online (demo)
          </span>
        </StatusBadge>
      </div>

      <DemoBanner message="Chat messages are local UI previews only. WebSocket delivery and Gemini AI moderation are scheduled for Phase 7." />

      <div className="grid gap-6 lg:grid-cols-12">
        <Card className="flex flex-col lg:col-span-8">
          <CardHeader
            title="Match Chat"
            description="Sample fan thread with timestamps, role labels, and moderation states"
            action={<StatusBadge tone="demo">Local Preview</StatusBadge>}
          />

          <div
            aria-label="Chat messages"
            className="max-h-[460px] flex-1 space-y-3 overflow-y-auto p-5"
          >
            {messages.map((msg) => {
              const isFlagged = msg.moderationStatus === 'flagged';
              const isPending = msg.moderationStatus === 'pending';
              return (
                <article
                  key={msg.id}
                  className={cn(
                    'flex items-start gap-3 rounded-lg border p-3.5',
                    isFlagged
                      ? 'border-extra/35 bg-extra/8'
                      : isPending
                        ? 'border-accent-border bg-accent-soft/45'
                        : 'border-line bg-canvas/55',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border font-mono text-xs font-bold',
                      msg.authorRole === 'admin'
                        ? 'border-accent-border bg-accent-soft text-accent'
                        : 'border-line-strong bg-elevated text-ink-primary',
                    )}
                  >
                    {msg.authorInitials}
                  </span>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-ink-primary">
                          {msg.authorName}
                        </span>
                        {msg.authorRole === 'admin' ? (
                          <StatusBadge tone="accent">Moderator</StatusBadge>
                        ) : null}
                        {isFlagged ? <StatusBadge tone="warning">Held</StatusBadge> : null}
                        {isPending ? <StatusBadge tone="info">Local</StatusBadge> : null}
                      </div>
                      <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                        {msg.timestampLabel}
                      </span>
                    </div>

                    <p className="text-sm leading-relaxed text-ink-secondary">{msg.content}</p>

                    {msg.moderationNote ? (
                      <p className="inline-flex items-center gap-1.5 pt-0.5 text-[11px] text-ink-muted">
                        <ShieldAlert className="h-3.5 w-3.5 text-extra" aria-hidden="true" />
                        {msg.moderationNote}
                      </p>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>

          <form
            onSubmit={handleSubmit}
            className="space-y-2 border-t border-line bg-canvas/40 p-4"
            noValidate
          >
            <div className="flex flex-col gap-2.5 sm:flex-row">
              <label htmlFor="fan-chat-input" className="sr-only">
                Write a chat message
              </label>
              <Input
                id="fan-chat-input"
                value={draft}
                onChange={(event) => {
                  setDraft(event.target.value);
                  if (feedback) setFeedback(null);
                }}
                placeholder="Share your take on the match (demo local preview)..."
                maxLength={280}
              />
              <Button
                type="submit"
                variant="primary"
                size="md"
                leftIcon={<Send className="h-4 w-4" aria-hidden="true" />}
              >
                Send
              </Button>
            </div>
            {feedback ? (
              <p role="status" className="text-xs text-ink-muted">
                {feedback}
              </p>
            ) : null}
          </form>
        </Card>

        <aside className="space-y-4 lg:col-span-4" aria-label="Moderation status">
          <Card>
            <CardHeader
              title="AI Moderation Status"
              description="Preview of safety feedback surfaced during Phase 7"
            />
            <CardContent className="space-y-3">
              <div className="flex items-start gap-3 rounded-lg border border-accent-border bg-accent-soft/60 p-3.5">
                <ShieldCheck
                  className="mt-0.5 h-4.5 w-4.5 shrink-0 text-accent"
                  aria-hidden="true"
                />
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-ink-primary">Healthy thread (demo)</p>
                  <p className="text-xs leading-relaxed text-ink-secondary">
                    Real moderation will score toxicity and spam server-side with Gemini before
                    broadcasting messages.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3 rounded-lg border border-line bg-canvas/55 p-3.5">
                <ShieldAlert
                  className="mt-0.5 h-4.5 w-4.5 shrink-0 text-extra"
                  aria-hidden="true"
                />
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-ink-primary">1 sample message held</p>
                  <p className="text-xs leading-relaxed text-ink-muted">
                    Flagged items display inline review notes instead of silently disappearing.
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="p-5">
            <h2 className="text-sm font-semibold text-ink-primary">Community Guidelines</h2>
            <ul className="mt-3 space-y-2 text-xs leading-relaxed text-ink-secondary">
              <li>• Keep banter focused on the match and tactics.</li>
              <li>• No abusive language, spam links, or personal attacks.</li>
              <li>• Moderators can review and remove flagged messages.</li>
            </ul>
          </Card>
        </aside>
      </div>
    </div>
  );
}
