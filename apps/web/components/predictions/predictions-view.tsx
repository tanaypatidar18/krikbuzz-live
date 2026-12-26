'use client';

import { useCallback, useEffect, useState } from 'react';
import type {
  LeaderboardEntry,
  PredictionBucket,
  PredictionRecordResponse,
} from '@krikbuzz/shared';
import { useMatchRealtimeEvents } from '@/hooks/use-match-realtime-events';
import {
  fetchLeaderboardApi,
  fetchMatchPredictionContext,
  fetchMyPredictions,
  PredictionApiError,
  submitPredictionApi,
  type MatchPredictionContext,
  type UserPredictionStats,
} from '@/lib/api/predictions';
import { cn } from '@/lib/cn';
import { ArrowUpRight, CheckCircle2, Lock, LogIn, RefreshCw, Trophy } from 'lucide-react';
import { ConnectionStatusBadge } from '@/components/match/connection-indicator';
import {
  Button,
  ButtonLink,
  Card,
  CardContent,
  CardHeader,
  EmptyState,
  LoadingSkeleton,
  StatusBadge,
} from '@/components/ui';

const MATCH_ID = 'demo';

const BUCKET_OPTIONS: readonly {
  readonly bucket: PredictionBucket;
  readonly label: string;
  readonly description: string;
}[] = [
  { bucket: '0-5', label: '0–5 runs', description: 'Tight bowling over or a wicket.' },
  { bucket: '6-10', label: '6–10 runs', description: 'Balanced rotation with a boundary.' },
  { bucket: '11+', label: '11+ runs', description: 'Expensive over with multiple boundaries.' },
];

export function PredictionsView() {
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket>('6-10');
  const [context, setContext] = useState<MatchPredictionContext | null>(null);
  const [predictions, setPredictions] = useState<readonly PredictionRecordResponse[]>([]);
  const [stats, setStats] = useState<UserPredictionStats | null>(null);
  const [leaderboard, setLeaderboard] = useState<readonly LeaderboardEntry[]>([]);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);
  const [participantLabel, setParticipantLabel] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [submitMessage, setSubmitMessage] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [liveCountForTarget, setLiveCountForTarget] = useState<number | null>(null);

  const loadData = useCallback(async (signal?: AbortSignal) => {
    try {
      const [ctx, board, mine] = await Promise.all([
        fetchMatchPredictionContext(MATCH_ID, signal),
        fetchLeaderboardApi(MATCH_ID, signal),
        fetchMyPredictions(MATCH_ID, signal),
      ]);
      setContext(ctx);
      setLeaderboard(board.entries.slice(0, 3));
      if (mine === null) {
        setIsAuthenticated(false);
        setParticipantLabel(null);
        setPredictions([]);
        setStats(null);
      } else {
        setIsAuthenticated(mine.participantType !== 'guest');
        setParticipantLabel(mine.participantType === 'guest' ? (mine.displayName ?? null) : null);
        setPredictions(mine.predictions);
        setStats(mine.stats);
      }
      setApiError(null);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setApiError(
        err instanceof Error
          ? `Live API unavailable (${err.message}). Start the backend server and retry.`
          : 'Live API unavailable. Start the backend server and retry.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadData]);

  const { connectionState, reconnectNow } = useMatchRealtimeEvents({
    matchId: MATCH_ID,
    onPredictionUpdate: (event) => {
      if (event.innings === context?.currentInnings && event.over === context?.targetOver) {
        setLiveCountForTarget(event.totalPredictions);
      }
    },
    onPredictionResult: () => {
      void loadData();
    },
    onLeaderboardUpdate: (event) => {
      setLeaderboard(event.entries.slice(0, 3));
    },
    onReconnect: () => loadData(),
  });

  const targetOver = context?.targetOver ?? null;
  const activeInnings = context?.currentInnings ?? 1;
  const existingForTarget = targetOver
    ? predictions.find((p) => p.innings === activeInnings && p.over === targetOver)
    : undefined;
  const matchEnded = context?.matchStatus === 'completed' || context?.matchStatus === 'abandoned';
  const canSubmit = Boolean(
    context &&
    !matchEnded &&
    targetOver !== null &&
    !context.targetOverLocked &&
    !existingForTarget &&
    !submitting,
  );

  async function handleSubmit() {
    if (!context || targetOver === null || !canSubmit) return;
    setSubmitting(true);
    setSubmitError(null);
    setSubmitMessage(null);
    try {
      const result = await submitPredictionApi(MATCH_ID, {
        innings: activeInnings,
        over: targetOver,
        bucket: selectedBucket,
      });
      if (result.participantType === 'guest' && result.displayName) {
        setIsAuthenticated(false);
        setParticipantLabel(result.displayName);
      }
      setSubmitMessage(
        `Submitted ${result.prediction.bucket} runs for Innings ${result.prediction.innings}, Over ${result.prediction.over}${result.participantType === 'guest' && result.displayName ? ` as ${result.displayName}` : ''}.`,
      );
      setLiveCountForTarget(result.totalPredictions);
      await loadData();
    } catch (err) {
      if (err instanceof PredictionApiError && err.status === 401) {
        setIsAuthenticated(false);
        setSubmitError(
          err.message || 'Unable to verify your session. Please retry as a guest or log in.',
        );
      } else {
        setSubmitError(
          err instanceof Error ? err.message : 'Unable to submit prediction. Please try again.',
        );
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
      <div className="flex flex-col gap-3 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-2">
          <p className="font-mono text-[11px] font-semibold tracking-[0.16em] text-accent uppercase">
            Predictions Arena
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-ink-primary sm:text-3xl">
            Call the next over
          </h1>
          <p className="text-sm text-ink-secondary">
            {context
              ? `Innings ${context.currentInnings} · Over ${context.currentOver} completed/active · ${context.oversPerInnings}-over match`
              : 'Exact bucket = 10 pts · Adjacent bucket = 3 pts · Incorrect = 0 pts'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <ConnectionStatusBadge state={connectionState} />
          {matchEnded ? (
            <StatusBadge tone="neutral">Match Completed</StatusBadge>
          ) : targetOver !== null && !context?.targetOverLocked ? (
            <StatusBadge tone="live" dot pulse>
              Over {targetOver} Open
            </StatusBadge>
          ) : context ? (
            <StatusBadge tone="warning">
              <span className="inline-flex items-center gap-1">
                <Lock className="h-3 w-3" aria-hidden="true" />
                Locked
              </span>
            </StatusBadge>
          ) : null}
          {apiError || connectionState === 'disconnected' ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => {
                void loadData();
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

      {loading ? (
        <Card className="space-y-4 p-6">
          <LoadingSkeleton className="h-8 w-56" />
          <div className="grid gap-3.5 sm:grid-cols-3">
            {[1, 2, 3].map((slot) => (
              <LoadingSkeleton key={slot} className="h-28 w-full" />
            ))}
          </div>
        </Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="min-w-0 space-y-6 lg:col-span-8">
            <Card tone={existingForTarget || context?.targetOverLocked ? 'default' : 'accent'}>
              <CardHeader
                title={
                  targetOver !== null
                    ? `Innings ${activeInnings} · Over ${targetOver} Runs Prediction`
                    : matchEnded
                      ? 'Predictions Closed'
                      : 'Waiting for Next Target Over'
                }
                description={
                  liveCountForTarget !== null
                    ? `Locks automatically when the first ball of Over ${targetOver ?? activeInnings} is bowled · ${liveCountForTarget} submitted`
                    : 'Choose one run bucket before the first ball is bowled. Exact = 10 pts, Adjacent = 3 pts.'
                }
              />
              <CardContent className="space-y-5">
                {isAuthenticated === false ? (
                  <div className="flex flex-col items-start justify-between gap-3 rounded-lg border border-line-strong bg-canvas/55 p-4 sm:flex-row sm:items-center">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge tone="demo">
                          {participantLabel ? `Guest: ${participantLabel}` : 'Guest Mode'}
                        </StatusBadge>
                        <span className="text-xs font-medium text-ink-primary">
                          No login required
                        </span>
                      </div>
                      <p className="text-xs text-ink-secondary">
                        {participantLabel
                          ? `Playing as ${participantLabel} — your predictions and leaderboard rank stay saved in this browser.`
                          : 'Pick a bucket below to play right away. Optional: log in anytime to save predictions to an account.'}
                      </p>
                    </div>
                    <ButtonLink
                      href="/login"
                      variant="secondary"
                      size="sm"
                      leftIcon={<LogIn className="h-4 w-4" aria-hidden="true" />}
                    >
                      Log In (Optional)
                    </ButtonLink>
                  </div>
                ) : null}

                <div
                  role="radiogroup"
                  aria-label="Run prediction buckets"
                  className="grid gap-3.5 sm:grid-cols-3"
                >
                  {BUCKET_OPTIONS.map((option) => {
                    const selected =
                      (existingForTarget?.bucket ?? selectedBucket) === option.bucket;
                    const disabled = !canSubmit;
                    return (
                      <button
                        key={option.bucket}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={disabled}
                        onClick={() => setSelectedBucket(option.bucket)}
                        className={cn(
                          'flex flex-col justify-between rounded-xl border p-4 text-left transition-colors duration-150',
                          'disabled:cursor-not-allowed',
                          selected
                            ? 'border-accent bg-accent-soft'
                            : 'border-line-strong bg-canvas/55 hover:border-ink-muted',
                          disabled && !selected && 'opacity-50',
                        )}
                      >
                        <span className="font-mono text-xl font-bold text-ink-primary tabular-nums">
                          {option.label}
                        </span>
                        <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
                          {option.description}
                        </p>
                      </button>
                    );
                  })}
                </div>

                {submitError ? (
                  <p role="alert" className="text-xs font-medium text-wicket">
                    {submitError}
                  </p>
                ) : null}
                {submitMessage ? (
                  <p className="inline-flex items-center gap-1.5 text-xs font-medium text-accent">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    {submitMessage}
                  </p>
                ) : null}

                <div className="flex flex-col items-start justify-between gap-3 border-t border-line pt-4 sm:flex-row sm:items-center">
                  <p className="text-xs text-ink-secondary">
                    {existingForTarget ? (
                      <span className="inline-flex items-center gap-1.5 font-medium text-accent">
                        <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                        Locked pick:{' '}
                        <strong className="font-mono">{existingForTarget.bucket}</strong> for Over{' '}
                        {existingForTarget.over} ({existingForTarget.status})
                      </span>
                    ) : matchEnded ? (
                      'This match has ended.'
                    ) : targetOver === null ? (
                      'No future overs remain in the current innings.'
                    ) : (
                      <span>
                        Selected bucket:{' '}
                        <strong className="font-mono text-ink-primary">{selectedBucket}</strong>
                      </span>
                    )}
                  </p>

                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    disabled={!canSubmit}
                    onClick={() => void handleSubmit()}
                  >
                    {submitting
                      ? 'Submitting...'
                      : existingForTarget
                        ? 'Submitted & Locked'
                        : 'Submit Prediction'}
                  </Button>
                </div>
              </CardContent>
            </Card>

            {/* User Prediction History */}
            <Card className="overflow-hidden">
              <CardHeader
                title="Your Prediction History"
                description={
                  stats
                    ? `${stats.totalPoints} pts · ${stats.exactCount} exact · ${stats.adjacentCount} adjacent · ${stats.accuracyPercent}% exact accuracy`
                    : 'Persisted predictions and automatic over scoring results'
                }
              />
              {predictions.length === 0 ? (
                <div className="p-6">
                  <EmptyState
                    title="No predictions yet"
                    description={
                      isAuthenticated
                        ? 'Submit a bucket above before the next over starts. Points are awarded automatically when 6 legal balls complete.'
                        : 'No account needed — submit a bucket above before the next over starts to see your history and earn points automatically.'
                    }
                  />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-line bg-canvas/45 text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                      <tr>
                        <th scope="col" className="px-5 py-3">
                          Innings / Over
                        </th>
                        <th scope="col" className="px-3 py-3">
                          Pick
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          Actual
                        </th>
                        <th scope="col" className="px-3 py-3">
                          Status
                        </th>
                        <th scope="col" className="px-5 py-3 text-right">
                          Points
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {predictions.map((item) => (
                        <tr key={item.id}>
                          <td className="px-5 py-3.5 font-mono font-semibold text-ink-primary tabular-nums">
                            Inn {item.innings} · Ov {item.over}
                          </td>
                          <td className="px-3 py-3.5 font-mono text-ink-secondary tabular-nums">
                            {item.bucket}
                          </td>
                          <td className="px-3 py-3.5 text-right font-mono text-ink-secondary tabular-nums">
                            {item.actualRuns !== null ? item.actualRuns : '—'}
                          </td>
                          <td className="px-3 py-3.5">
                            {item.status === 'pending' ? (
                              <StatusBadge tone="warning">Pending</StatusBadge>
                            ) : item.status === 'exact' ? (
                              <StatusBadge tone="accent">Exact</StatusBadge>
                            ) : item.status === 'adjacent' ? (
                              <StatusBadge tone="info">Adjacent</StatusBadge>
                            ) : (
                              <StatusBadge tone="danger">Missed</StatusBadge>
                            )}
                          </td>
                          <td className="px-5 py-3.5 text-right font-mono font-semibold text-ink-primary tabular-nums">
                            {item.pointsAwarded !== null ? `+${item.pointsAwarded}` : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </div>

          <aside className="lg:col-span-4" aria-label="Leaderboard preview">
            <Card>
              <CardHeader
                title="Top Predictors"
                description="Live database standings"
                action={<Trophy className="h-4.5 w-4.5 text-accent" aria-hidden="true" />}
              />
              <CardContent className="space-y-3">
                {leaderboard.length === 0 ? (
                  <p className="text-xs text-ink-muted">
                    No scored predictions yet. Rankings appear once an over completes.
                  </p>
                ) : (
                  leaderboard.map((entry) => (
                    <div
                      key={entry.userId}
                      className="flex items-center justify-between gap-3 rounded-lg border border-line bg-canvas/55 px-3.5 py-3"
                    >
                      <div className="flex items-center gap-3">
                        <span className="flex h-7 w-7 items-center justify-center rounded-md bg-elevated font-mono text-xs font-bold text-accent tabular-nums">
                          #{entry.rank}
                        </span>
                        <div>
                          <p className="text-sm font-semibold text-ink-primary">
                            {entry.displayName}
                          </p>
                          <p className="text-xs text-ink-muted tabular-nums">
                            {entry.accuracyPercent}% exact
                          </p>
                        </div>
                      </div>
                      <p className="font-mono text-sm font-bold text-ink-primary tabular-nums">
                        {entry.totalPoints}
                      </p>
                    </div>
                  ))
                )}

                <ButtonLink
                  href="/leaderboard"
                  variant="secondary"
                  size="md"
                  className="mt-2 w-full"
                  rightIcon={<ArrowUpRight className="h-4 w-4" aria-hidden="true" />}
                >
                  View Full Leaderboard
                </ButtonLink>
              </CardContent>
            </Card>
          </aside>
        </div>
      )}
    </div>
  );
}
