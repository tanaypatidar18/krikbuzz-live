'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUp, Mic, MicOff, RotateCcw, Sparkles, Square, Volume2, VolumeX } from 'lucide-react';
import { SUGGESTED_MATCH_QUESTIONS } from '@/data/mock/ask';
import { askMatchApi } from '@/lib/api/ai';
import { cn } from '@/lib/cn';
import {
  getSpeechRecognitionConstructor,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  mapSpeechErrorMessage,
  sanitizeSpeechText,
  type SpeechRecognitionLike,
} from '@/lib/voice/speech';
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

  // Voice input (SpeechRecognition) & output (SpeechSynthesis) state
  const [sttSupported, setSttSupported] = useState(false);
  const [ttsSupported, setTtsSupported] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const stopSpeaking = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakingMessageId(null);
  }, []);

  const speakMessage = useCallback((messageId: string, text: string) => {
    if (!isSpeechSynthesisSupported()) return;
    const cleaned = sanitizeSpeechText(text, 600);
    if (!cleaned) return;

    // Cancel any active speech so audio never overlaps.
    window.speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(cleaned);
    utterance.lang = 'en-IN';
    utterance.rate = 1.0;
    utterance.onend = () => {
      setSpeakingMessageId((current) => (current === messageId ? null : current));
    };
    utterance.onerror = () => {
      setSpeakingMessageId((current) => (current === messageId ? null : current));
    };

    setSpeakingMessageId(messageId);
    window.speechSynthesis.speak(utterance);
  }, []);

  const stopListening = useCallback(() => {
    const active = recognitionRef.current;
    if (active) {
      try {
        active.stop();
      } catch {
        // Ignore if already stopped.
      }
    }
    setIsListening(false);
  }, []);

  useEffect(() => {
    setSttSupported(isSpeechRecognitionSupported());
    setTtsSupported(isSpeechSynthesisSupported());

    return () => {
      if (recognitionRef.current) {
        recognitionRef.current.onresult = null;
        recognitionRef.current.onerror = null;
        recognitionRef.current.onend = null;
        try {
          recognitionRef.current.abort();
        } catch {
          // Ignore abort errors on unmount.
        }
        recognitionRef.current = null;
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const toggleVoiceInput = useCallback(() => {
    setVoiceError(null);
    setValidationError(null);

    if (isListening) {
      stopListening();
      return;
    }

    const RecognitionCtor = getSpeechRecognitionConstructor();
    if (!RecognitionCtor) {
      setVoiceError('Voice input is not supported in this browser. Please type your question.');
      return;
    }

    stopSpeaking();

    try {
      const recognition = new RecognitionCtor();
      recognition.lang = 'en-IN';
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      let receivedTranscript = false;

      recognition.onresult = (event) => {
        let combined = '';
        for (const result of Array.from(event.results)) {
          const item = result?.[0];
          if (item?.transcript) {
            combined += `${item.transcript} `;
          }
        }
        const cleaned = sanitizeSpeechText(combined, 280);
        if (cleaned) {
          receivedTranscript = true;
          // Place editable transcript into the input so user can verify before sending.
          setQuestion(cleaned);
        }
      };

      recognition.onerror = (event) => {
        if (event.error !== 'aborted') {
          setVoiceError(mapSpeechErrorMessage(event.error));
        }
        setIsListening(false);
      };

      recognition.onend = () => {
        setIsListening(false);
        recognitionRef.current = null;
        if (!receivedTranscript) {
          setVoiceError(
            (prev) => prev ?? 'No speech was captured. Try again or type your question.',
          );
        }
      };

      recognitionRef.current = recognition;
      setIsListening(true);
      recognition.start();
    } catch {
      setIsListening(false);
      setVoiceError('Unable to start microphone listening. Please type your question.');
    }
  }, [isListening, stopListening, stopSpeaking]);

  const submitQuestion = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (trimmed.length < 2) {
      setValidationError('Please enter at least 2 characters.');
      return;
    }

    if (isListening) {
      stopListening();
    }

    setValidationError(null);
    setVoiceError(null);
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
      const assistantId = `a-${Date.now() + 1}`;
      setMessages((prev) => [
        ...prev,
        {
          id: assistantId,
          role: 'assistant',
          content: result.answer,
          timestampLabel: 'Verified match facts',
        },
      ]);
      if (autoSpeak && ttsSupported) {
        speakMessage(assistantId, result.answer);
      }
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

  const micTooltip = !sttSupported
    ? 'Voice input is not supported in this browser'
    : isListening
      ? 'Stop listening'
      : 'Start voice input';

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
            {sttSupported ? <StatusBadge tone="neutral">Voice Ready</StatusBadge> : null}
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-ink-primary sm:text-3xl">
            Match Intelligence Assistant
          </h1>
          <p className="text-sm text-ink-secondary">
            Powered by PostgreSQL-verified scoreboard facts explained cleanly with Gemini AI.
          </p>
        </div>

        {ttsSupported ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              const next = !autoSpeak;
              setAutoSpeak(next);
              if (!next) stopSpeaking();
            }}
            leftIcon={
              autoSpeak ? (
                <Volume2 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              ) : (
                <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
              )
            }
          >
            {autoSpeak ? 'Read Replies: On' : 'Read Replies: Off'}
          </Button>
        ) : null}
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
              stopSpeaking();
              stopListening();
              setMessages([]);
              setError(null);
              setVoiceError(null);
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
                const isSpeaking = speakingMessageId === entry.id;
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
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[10px] text-ink-muted">
                            {entry.timestampLabel}
                          </span>
                          {!isUser && ttsSupported ? (
                            <button
                              type="button"
                              onClick={() =>
                                isSpeaking ? stopSpeaking() : speakMessage(entry.id, entry.content)
                              }
                              aria-label={isSpeaking ? 'Stop reading answer' : 'Read answer aloud'}
                              className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-0.5 text-[10px] font-medium text-ink-secondary transition-colors hover:border-accent-border hover:text-ink-primary"
                            >
                              {isSpeaking ? (
                                <>
                                  <Square className="h-2.5 w-2.5" aria-hidden="true" />
                                  Stop
                                </>
                              ) : (
                                <>
                                  <Volume2 className="h-2.5 w-2.5" aria-hidden="true" />
                                  Speak
                                </>
                              )}
                            </button>
                          ) : null}
                        </div>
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
          {isListening ? (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center justify-between gap-2 rounded-lg border border-accent-border bg-accent-soft px-3 py-1.5 text-xs font-medium text-ink-primary"
            >
              <span className="inline-flex items-center gap-2">
                <span className="h-2 w-2 animate-pulse rounded-full bg-accent" aria-hidden="true" />
                Listening… speak your cricket question. Edit the transcript before submitting.
              </span>
              <button
                type="button"
                onClick={stopListening}
                className="text-xs font-semibold text-accent hover:underline"
              >
                Stop
              </button>
            </div>
          ) : null}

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

            <Tooltip content={micTooltip}>
              <IconButton
                label={micTooltip}
                variant="secondary"
                size="md"
                className={
                  isListening ? 'border-accent-border bg-accent-soft text-accent' : undefined
                }
                disabled={!sttSupported || loading}
                onClick={toggleVoiceInput}
              >
                {isListening ? (
                  <MicOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Mic className="h-4 w-4" aria-hidden="true" />
                )}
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
          ) : voiceError ? (
            <p role="alert" className="text-xs font-medium text-wicket">
              {voiceError}
            </p>
          ) : (
            <p className="text-[11px] text-ink-muted">
              Answers are grounded strictly in verified database match facts.
              {!sttSupported
                ? ' Voice input requires a browser supporting Web Speech Recognition.'
                : ' Voice input fills the box for review before sending.'}
            </p>
          )}
        </form>
      </Card>
    </div>
  );
}
