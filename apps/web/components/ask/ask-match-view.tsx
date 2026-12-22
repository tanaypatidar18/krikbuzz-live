'use client';

import { useState, type FormEvent } from 'react';
import { ArrowUp, Mic, RotateCcw, Sparkles } from 'lucide-react';
import {
  DEMO_ASK_ANSWERS,
  DEMO_INITIAL_CONVERSATION,
  SUGGESTED_MATCH_QUESTIONS,
} from '@/data/mock/ask';
import type { MockAskExchange } from '@/data/mock/types';
import { cn } from '@/lib/cn';
import { DemoBanner } from '@/components/layout/demo-banner';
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

type PreviewMode = 'ready' | 'loading' | 'error';

export function AskMatchView() {
  const [messages, setMessages] = useState<readonly MockAskExchange[]>(DEMO_INITIAL_CONVERSATION);
  const [question, setQuestion] = useState('');
  const [previewMode, setPreviewMode] = useState<PreviewMode>('ready');
  const [validationError, setValidationError] = useState<string | null>(null);

  const askQuestion = (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed) {
      setValidationError('Please enter a question about the match.');
      return;
    }

    setValidationError(null);
    setPreviewMode('ready');

    const userEntry: MockAskExchange = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: trimmed,
      timestampLabel: 'Just now',
    };

    const replyText =
      DEMO_ASK_ANSWERS[trimmed] ??
      'Demo response: Live Gemini-grounded answers will query the persisted match state (balls, innings, player stats) once Phase 8 connects.';

    const assistantEntry: MockAskExchange = {
      id: `a-${Date.now() + 1}`,
      role: 'assistant',
      content: replyText,
      timestampLabel: 'Demo fixture · 16.3 overs',
      contextTag: 'Demo Data',
      status: 'ok',
    };

    setMessages((prev) => [...prev, userEntry, assistantEntry]);
    setQuestion('');
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    askQuestion(question);
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
      {/* Assistant Header */}
      <div className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone="accent">
              <span className="inline-flex items-center gap-1">
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                Ask the Match
              </span>
            </StatusBadge>
            <StatusBadge tone="demo">Gemini connects in Phase 8</StatusBadge>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-ink-primary sm:text-3xl">
            Match Intelligence Assistant
          </h1>
          <p className="text-sm text-ink-secondary">
            Query batting leaders, run rates, wickets, and over summaries in plain English.
          </p>
        </div>

        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Preview assistant states"
        >
          <span className="mr-1 font-mono text-[10px] font-semibold tracking-wider text-ink-muted uppercase">
            State preview:
          </span>
          {(['ready', 'loading', 'error'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={previewMode === mode}
              onClick={() => setPreviewMode(mode)}
              className={cn(
                'rounded-md border px-2.5 py-1 text-xs font-medium capitalize transition-colors',
                previewMode === mode
                  ? 'border-accent-border bg-accent-soft text-accent'
                  : 'border-line bg-elevated/60 text-ink-muted hover:border-line-strong hover:text-ink-primary',
              )}
            >
              {mode}
            </button>
          ))}
        </div>
      </div>

      <DemoBanner message="Responses are served from static demo fixtures only. No external Gemini API call is made during Phase 2." />

      {/* Suggested Question Chips */}
      <section aria-label="Suggested questions" className="space-y-2.5">
        <p className="font-mono text-[11px] font-semibold tracking-[0.14em] text-ink-muted uppercase">
          Suggested Questions
        </p>
        <div className="flex flex-wrap gap-2">
          {SUGGESTED_MATCH_QUESTIONS.map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => askQuestion(chip)}
              className="rounded-lg border border-line-strong bg-surface px-3.5 py-2 text-xs font-medium text-ink-secondary transition-colors hover:border-accent-border hover:bg-accent-soft hover:text-ink-primary"
            >
              {chip}
            </button>
          ))}
        </div>
      </section>

      {/* Conversation Area */}
      <Card tone="elevated" className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-line bg-canvas/45 px-5 py-3">
          <span className="text-xs font-semibold text-ink-primary">
            Conversation · Coastal T20 Cup Match 14
          </span>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => {
              setMessages(DEMO_INITIAL_CONVERSATION);
              setPreviewMode('ready');
              setValidationError(null);
            }}
          >
            Reset
          </Button>
        </div>

        <CardContent className="space-y-4">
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

          {previewMode === 'loading' ? (
            <div
              role="status"
              aria-label="Loading assistant response preview"
              className="max-w-xl space-y-2 rounded-xl border border-line bg-canvas/60 p-4"
            >
              <LoadingSkeleton className="h-3 w-32" />
              <LoadingSkeleton className="h-3.5 w-full" />
              <LoadingSkeleton className="h-3.5 w-4/5" />
            </div>
          ) : null}

          {previewMode === 'error' ? (
            <ErrorState
              title="Assistant temporarily unavailable (preview)"
              message="Demo error state: Gemini API grounding will return clear retry guidance if rate limits or timeouts occur in Phase 8."
              onRetry={() => setPreviewMode('ready')}
            />
          ) : null}
        </CardContent>

        {/* Input Bar */}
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
              hasError={Boolean(validationError)}
              onChange={(event) => {
                setQuestion(event.target.value);
                if (validationError) setValidationError(null);
              }}
              placeholder="Ask about scores, batters, run rates, or overs..."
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
              Tip: click any suggested chip above for instant demo fixture answers.
            </p>
          )}
        </form>
      </Card>
    </div>
  );
}
