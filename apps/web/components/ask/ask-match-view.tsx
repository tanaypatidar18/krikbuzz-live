'use client';

import { useState, type FormEvent } from 'react';
import { ArrowUp, Mic, RotateCcw, Sparkles } from 'lucide-react';
import { SUGGESTED_MATCH_QUESTIONS } from '@/data/mock/ask';
import { askMatchApi } from '@/lib/api/ai';
import { cn } from '@/lib/cn';
import {
  Button,
  Card,
  CardContent,
  ErrorState,
  IconButton,
  Input,
  LoadingSkeleton,
  StatusBadge,
  Tooltip,
} from '@/components/ui';

const MATCH_ID = 'demo';

interface ConversationMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly content: string;
  readonly timestampLabel: string;
}

export function AskMatchView() {
  const [messages, setMessages] = useState<readonly ConversationMessage[]>([]);
  const [question, setQuestion] = useState('');
  const [lastFailedQuestion, setLastFailedQuestion] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  const submitQuestion = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (trimmed.length < 2) {
      setValidationError('Please enter at least 2 characters.');
      return;
    }

    setValidationError(null);
    setError(null);
    setLastFailedQuestion(null);
    setLoading(true);
    setQuestion('');

    const userEntry: ConversationMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: trimmed,
      timestampLabel: 'Now',
    };
    setMessages((prev) => [...prev, userEntry]);

    try {
      const result = await askMatchApi(MATCH_ID, trimmed);
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now() + 1}`,
          role: 'assistant',
          content: result.answer,
          timestampLabel: 'Verified match facts',
        },
      ]);
    } catch (err) {
      setLastFailedQuestion(trimmed);
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to reach Ask the Match right now. Please try again.',
      );
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitQuestion(question);
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
      <div className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone="accent">
              <span className="inline-flex items-center gap-1">
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                Ask the Match
              </span>
            </StatusBadge>
            <StatusBadge tone="live">Verified Facts Only</StatusBadge>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-ink-primary sm:text-3xl">
            Match Intelligence Assistant
          </h1>
          <p className="text-sm text-ink-secondary">
            Powered by PostgreSQL-verified scoreboard facts explained cleanly with Gemini AI.
          </p>
        </div>
      </div>

      <section aria-label="Suggested questions" className="space-y-2.5">
        <p className="font-mono text-[11px] font-semibold tracking-[0.14em] text-ink-muted uppercase">
          Suggested Questions
        </p>
        <div className="flex flex-wrap gap-2">
          {SUGGESTED_MATCH_QUESTIONS.map((chip) => (
            <button
              key={chip}
              type="button"
              disabled={loading}
              onClick={() => void submitQuestion(chip)}
              className="rounded-lg border border-line-strong bg-surface px-3.5 py-2 text-xs font-medium text-ink-secondary transition-colors hover:border-accent-border hover:bg-accent-soft hover:text-ink-primary disabled:opacity-50"
            >
              {chip}
            </button>
          ))}
        </div>
      </section>

      <Card tone="elevated" className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-line bg-canvas/45 px-5 py-3">
          <span className="text-xs font-semibold text-ink-primary">Conversation · Demo Match</span>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => {
              setMessages([]);
              setError(null);
              setValidationError(null);
              setLastFailedQuestion(null);
            }}
          >
            Clear
          </Button>
        </div>

        <CardContent className="min-h-[200px] space-y-4">
          {messages.length === 0 && !loading && !error ? (
            <p className="py-6 text-center text-sm text-ink-muted">
              Ask about the current score, batters, bowlers, run rate, wickets, target, or last
              over.
            </p>
          ) : (
            <div aria-label="Conversation transcript" className="space-y-3.5">
              {messages.map((entry) => {
                const isUser = entry.role === 'user';
                return (
                  <div
                    key={entry.id}
                    className={cn('flex', isUser ? 'justify-end' : 'justify-start')}
                  >
                    <div
                      className={cn(
                        'max-w-2xl space-y-1.5 rounded-xl border px-4 py-3',
                        isUser
                          ? 'border-accent-border bg-accent-soft text-ink-primary'
                          : 'border-line bg-canvas/70 text-ink-secondary',
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-ink-primary">
                          {isUser ? (
                            'You'
                          ) : (
                            <>
                              <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                              Krikbuzz Assistant
                            </>
                          )}
                        </span>
                        <span className="font-mono text-[10px] text-ink-muted">
                          {entry.timestampLabel}
                        </span>
                      </div>
                      <p className="text-sm leading-relaxed">{entry.content}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {loading ? (
            <div
              role="status"
              aria-label="Loading assistant response"
              className="max-w-xl space-y-2 rounded-xl border border-line bg-canvas/60 p-4"
            >
              <LoadingSkeleton className="h-3 w-32" />
              <LoadingSkeleton className="h-3.5 w-full" />
              <LoadingSkeleton className="h-3.5 w-4/5" />
            </div>
          ) : null}

          {error ? (
            <ErrorState
              title="Assistant unavailable"
              message={error}
              onRetry={
                lastFailedQuestion ? () => void submitQuestion(lastFailedQuestion) : undefined
              }
            />
          ) : null}
        </CardContent>

        <form
          onSubmit={handleSubmit}
          className="space-y-2 border-t border-line bg-canvas/55 p-4"
          noValidate
        >
          <div className="flex items-center gap-2">
            <label htmlFor="ask-match-input" className="sr-only">
              Ask a question about the match
            </label>
            <Input
              id="ask-match-input"
              value={question}
              disabled={loading}
              hasError={Boolean(validationError)}
              onChange={(event) => {
                setQuestion(event.target.value);
                if (validationError) setValidationError(null);
              }}
              placeholder="Ask about scores, batters, run rates, or overs..."
              maxLength={280}
            />

            <Tooltip content="Voice input connects in Phase 9">
              <IconButton
                label="Voice input placeholder (available in Phase 9)"
                variant="secondary"
                size="md"
                disabled
              >
                <Mic className="h-4 w-4" aria-hidden="true" />
              </IconButton>
            </Tooltip>

            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={loading}
              leftIcon={<ArrowUp className="h-4 w-4" aria-hidden="true" />}
            >
              Ask
            </Button>
          </div>
          {validationError ? (
            <p role="alert" className="text-xs font-medium text-wicket">
              {validationError}
            </p>
          ) : (
            <p className="text-[11px] text-ink-muted">
              Answers are grounded strictly in verified database match facts.
            </p>
          )}
        </form>
      </Card>
    </div>
  );
}
