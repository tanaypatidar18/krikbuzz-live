'use client';

import { useState } from 'react';
import { ArrowUpRight, CheckCircle2, Clock, Lock, RotateCcw, Trophy } from 'lucide-react';
import type { PredictionBucket } from '@krikbuzz/shared';
import { DEMO_LEADERBOARD } from '@/data/mock/leaderboard';
import { DEMO_MATCH_DATA } from '@/data/mock/match';
import {
  DEMO_ACTIVE_OVER_NUMBER,
  DEMO_PREDICTION_BUCKETS,
  DEMO_PREDICTION_HISTORY,
  DEMO_SECONDS_REMAINING_LABEL,
} from '@/data/mock/predictions';
import { cn } from '@/lib/cn';
import { DemoBanner } from '@/components/layout/demo-banner';
import { Button, ButtonLink, Card, CardContent, CardHeader, StatusBadge } from '@/components/ui';

export function PredictionsView() {
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket>('6-10');
  const [isLocked, setIsLocked] = useState(false);

  const { match, battingScore } = DEMO_MATCH_DATA;
  const topThree = DEMO_LEADERBOARD.slice(0, 3);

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
            {match.title} · {battingScore.teamShortName} {battingScore.runs}/{battingScore.wickets}{' '}
            ({battingScore.overs} ov)
          </p>
        </div>
        <StatusBadge tone="warning" dot>
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3 w-3" aria-hidden="true" />
            {DEMO_SECONDS_REMAINING_LABEL}
          </span>
        </StatusBadge>
      </div>

      <DemoBanner message="Predictions are local UI state previews only. No picks are persisted or scored until Phase 6." />

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="min-w-0 space-y-6 lg:col-span-8">
          {/* Active Prediction Card */}
          <Card tone={isLocked ? 'default' : 'accent'}>
            <CardHeader
              title={`Over ${DEMO_ACTIVE_OVER_NUMBER} Runs Prediction`}
              description="Choose one run bucket before the first ball is bowled."
              action={
                isLocked ? (
                  <StatusBadge tone="warning">
                    <span className="inline-flex items-center gap-1">
                      <Lock className="h-3 w-3" aria-hidden="true" />
                      Locked (Demo)
                    </span>
                  </StatusBadge>
                ) : (
                  <StatusBadge tone="live" dot pulse>
                    Open (Demo)
                  </StatusBadge>
                )
              }
            />
            <CardContent className="space-y-5">
              <div
                role="radiogroup"
                aria-label={`Run prediction buckets for over ${DEMO_ACTIVE_OVER_NUMBER}`}
                className="grid gap-3.5 sm:grid-cols-3"
              >
                {DEMO_PREDICTION_BUCKETS.map((option) => {
                  const selected = selectedBucket === option.bucket;
                  return (
                    <button
                      key={option.bucket}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={isLocked}
                      onClick={() => setSelectedBucket(option.bucket)}
                      className={cn(
                        'flex flex-col justify-between rounded-xl border p-4 text-left transition-colors duration-150',
                        'disabled:cursor-not-allowed',
                        selected
                          ? 'border-accent bg-accent-soft'
                          : 'border-line-strong bg-canvas/55 hover:border-ink-muted',
                        isLocked && !selected && 'opacity-45',
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-mono text-xl font-bold text-ink-primary tabular-nums">
                          {option.label}
                        </span>
                        <span
                          className={cn(
                            'rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums',
                            selected ? 'bg-accent text-accent-ink' : 'bg-elevated text-ink-muted',
                          )}
                        >
                          {option.multiplier}
                        </span>
                      </div>
                      <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
                        {option.description}
                      </p>
                      <div className="mt-4 space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-ink-muted">
                          <span>Community (demo)</span>
                          <span className="font-mono tabular-nums">{option.communityPercent}%</span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-elevated">
                          <div
                            className={cn(
                              'h-full rounded-full',
                              selected ? 'bg-accent' : 'bg-ink-muted/60',
                            )}
                            style={{ width: `${option.communityPercent}%` }}
                          />
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-col items-start justify-between gap-3 border-t border-line pt-4 sm:flex-row sm:items-center">
                <p className="text-xs text-ink-secondary">
                  {isLocked ? (
                    <span className="inline-flex items-center gap-1.5 font-medium text-accent">
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      Demo pick locked: <strong className="font-mono">{selectedBucket}</strong> runs
                      for Over {DEMO_ACTIVE_OVER_NUMBER}.
                    </span>
                  ) : (
                    <span>
                      Selected bucket:{' '}
                      <strong className="font-mono text-ink-primary">{selectedBucket}</strong> runs
                      (preview only — not saved to backend).
                    </span>
                  )}
                </p>

                <div className="flex items-center gap-2">
                  {isLocked ? (
                    <Button
                      variant="secondary"
                      size="md"
                      leftIcon={<RotateCcw className="h-4 w-4" aria-hidden="true" />}
                      onClick={() => setIsLocked(false)}
                    >
                      Reset Demo State
                    </Button>
                  ) : (
                    <Button
                      variant="primary"
                      size="md"
                      leftIcon={<Lock className="h-4 w-4" aria-hidden="true" />}
                      onClick={() => setIsLocked(true)}
                    >
                      Preview Lock State
                    </Button>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Prediction History */}
          <Card className="overflow-hidden">
            <CardHeader
              title="Prediction History"
              description="Sample over-by-over outcomes showing locked, correct, and missed states"
            />
            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-line bg-canvas/45 text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                  <tr>
                    <th scope="col" className="px-5 py-3">
                      Over
                    </th>
                    <th scope="col" className="px-3 py-3">
                      Bucket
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
                  {DEMO_PREDICTION_HISTORY.map((item) => (
                    <tr key={item.id}>
                      <td className="px-5 py-3.5 font-mono font-semibold text-ink-primary tabular-nums">
                        Over {item.overNumber}
                      </td>
                      <td className="px-3 py-3.5 font-mono text-ink-secondary tabular-nums">
                        {item.selectedBucket}
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-ink-secondary tabular-nums">
                        {item.actualRuns !== undefined ? item.actualRuns : '—'}
                      </td>
                      <td className="px-3 py-3.5">
                        {item.status === 'locked' ? (
                          <StatusBadge tone="warning">Locked</StatusBadge>
                        ) : item.status === 'settled_correct' ? (
                          <StatusBadge tone="accent">Correct</StatusBadge>
                        ) : (
                          <StatusBadge tone="danger">Missed</StatusBadge>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono font-semibold text-ink-primary tabular-nums">
                        {item.pointsAwarded > 0 ? `+${item.pointsAwarded}` : '0'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <ul className="divide-y divide-line sm:hidden">
              {DEMO_PREDICTION_HISTORY.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-3 px-4 py-3.5">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-ink-primary tabular-nums">
                        Over {item.overNumber}
                      </span>
                      {item.status === 'locked' ? (
                        <StatusBadge tone="warning">Locked</StatusBadge>
                      ) : item.status === 'settled_correct' ? (
                        <StatusBadge tone="accent">Correct</StatusBadge>
                      ) : (
                        <StatusBadge tone="danger">Missed</StatusBadge>
                      )}
                    </div>
                    <p className="font-mono text-[11px] text-ink-muted tabular-nums">
                      Pick: {item.selectedBucket} · Actual:{' '}
                      {item.actualRuns !== undefined ? item.actualRuns : '—'}
                    </p>
                  </div>
                  <p className="shrink-0 font-mono text-sm font-bold text-ink-primary tabular-nums">
                    {item.pointsAwarded > 0 ? `+${item.pointsAwarded}` : '0'}
                  </p>
                </li>
              ))}
            </ul>
          </Card>
        </div>

        {/* Leaderboard Preview Sidebar */}
        <aside className="lg:col-span-4" aria-label="Leaderboard preview">
          <Card>
            <CardHeader
              title="Top Predictors"
              description="Current demo match standing"
              action={<Trophy className="h-4.5 w-4.5 text-accent" aria-hidden="true" />}
            />
            <CardContent className="space-y-3">
              {topThree.map((entry) => (
                <div
                  key={entry.userId}
                  className="flex items-center justify-between gap-3 rounded-lg border border-line bg-canvas/55 px-3.5 py-3"
                >
                  <div className="flex items-center gap-3">
                    <span className="flex h-7 w-7 items-center justify-center rounded-md bg-elevated font-mono text-xs font-bold text-accent tabular-nums">
                      #{entry.rank}
                    </span>
                    <div>
                      <p className="text-sm font-semibold text-ink-primary">{entry.displayName}</p>
                      <p className="text-xs text-ink-muted tabular-nums">
                        {entry.accuracyPercent}% accuracy
                      </p>
                    </div>
                  </div>
                  <p className="font-mono text-sm font-bold text-ink-primary tabular-nums">
                    {entry.points.toLocaleString()}
                  </p>
                </div>
              ))}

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
    </div>
  );
}
