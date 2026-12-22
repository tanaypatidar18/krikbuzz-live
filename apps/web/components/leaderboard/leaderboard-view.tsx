'use client';

import { useState } from 'react';
import { Flame, Trophy } from 'lucide-react';
import { DEMO_LEADERBOARD } from '@/data/mock/leaderboard';
import { cn } from '@/lib/cn';
import { DemoBanner } from '@/components/layout/demo-banner';
import {
  ButtonLink,
  Card,
  CardHeader,
  EmptyState,
  LoadingSkeleton,
  StatusBadge,
} from '@/components/ui';

type ViewMode = 'ranked' | 'loading' | 'empty';

export function LeaderboardView() {
  const [viewMode, setViewMode] = useState<ViewMode>('ranked');
  const podium = DEMO_LEADERBOARD.slice(0, 3);

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
      <div className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-2">
          <p className="font-mono text-[11px] font-semibold tracking-[0.16em] text-accent uppercase">
            Rankings
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-ink-primary sm:text-3xl">
            Live Leaderboard
          </h1>
          <p className="text-sm text-ink-secondary">
            Season &amp; match standings ranked by prediction points and hit accuracy.
          </p>
        </div>

        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Preview leaderboard states"
        >
          <span className="mr-1 font-mono text-[10px] font-semibold tracking-wider text-ink-muted uppercase">
            State preview:
          </span>
          {(['ranked', 'loading', 'empty'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={viewMode === mode}
              onClick={() => setViewMode(mode)}
              className={cn(
                'rounded-md border px-2.5 py-1 text-xs font-medium capitalize transition-colors',
                viewMode === mode
                  ? 'border-accent-border bg-accent-soft text-accent'
                  : 'border-line bg-elevated/60 text-ink-muted hover:border-line-strong hover:text-ink-primary',
              )}
            >
              {mode}
            </button>
          ))}
        </div>
      </div>

      <DemoBanner message="Leaderboard rows, streaks, and your highlighted position are mock demo records awaiting Phase 6 database aggregation." />

      {viewMode === 'loading' ? (
        <Card className="space-y-4 p-5">
          <div className="grid gap-4 sm:grid-cols-3">
            {[1, 2, 3].map((slot) => (
              <LoadingSkeleton key={slot} className="h-24 w-full" />
            ))}
          </div>
          <div className="space-y-2.5 pt-2">
            {[1, 2, 3, 4, 5].map((row) => (
              <LoadingSkeleton key={row} className="h-12 w-full" />
            ))}
          </div>
        </Card>
      ) : viewMode === 'empty' ? (
        <EmptyState
          icon={<Trophy className="h-5 w-5" aria-hidden="true" />}
          title="No rankings yet"
          description="Leaderboard standings appear once the first over settles and player predictions are scored."
          action={
            <ButtonLink href="/predictions" variant="primary" size="sm">
              Go to Predictions
            </ButtonLink>
          }
        />
      ) : (
        <>
          {/* Top 3 podium cards */}
          <div className="grid gap-4 md:grid-cols-3">
            {podium.map((player) => (
              <Card
                key={player.userId}
                tone={player.rank === 1 ? 'accent' : 'default'}
                className="flex items-center justify-between gap-4 p-5"
              >
                <div className="flex items-center gap-3.5">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-line-strong bg-elevated font-mono text-sm font-bold text-ink-primary">
                    {player.initials}
                  </span>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-bold text-accent">
                        #{player.rank}
                      </span>
                      <p className="text-sm font-semibold text-ink-primary">{player.displayName}</p>
                    </div>
                    <p className="mt-0.5 text-xs text-ink-muted tabular-nums">
                      {player.correctPredictions}/{player.totalPredictions} correct ·{' '}
                      {player.accuracyPercent}%
                    </p>
                  </div>
                </div>
                <div className="text-right font-mono tabular-nums">
                  <p className="text-xl font-bold text-ink-primary">
                    {player.points.toLocaleString()}
                  </p>
                  <p className="text-[10px] uppercase tracking-wider text-ink-muted">pts</p>
                </div>
              </Card>
            ))}
          </div>

          {/* Full standings */}
          <Card className="overflow-hidden">
            <CardHeader
              title="All Standings"
              description="Current user row highlighted using demo identity"
              action={<StatusBadge tone="demo">8 Demo Players</StatusBadge>}
            />

            {/* Desktop table */}
            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-line bg-canvas/45 text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                  <tr>
                    <th scope="col" className="px-5 py-3">
                      Rank
                    </th>
                    <th scope="col" className="px-3 py-3">
                      Player
                    </th>
                    <th scope="col" className="px-3 py-3 text-right">
                      Correct
                    </th>
                    <th scope="col" className="px-3 py-3 text-right">
                      Accuracy
                    </th>
                    <th scope="col" className="px-3 py-3 text-right">
                      Streak
                    </th>
                    <th scope="col" className="px-5 py-3 text-right">
                      Points
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {DEMO_LEADERBOARD.map((entry) => (
                    <tr
                      key={entry.userId}
                      className={
                        entry.isCurrentUser
                          ? 'bg-accent-soft ring-1 ring-inset ring-accent-border'
                          : 'hover:bg-elevated/40'
                      }
                    >
                      <td className="px-5 py-3.5 font-mono font-bold text-ink-primary tabular-nums">
                        #{entry.rank}
                      </td>
                      <td className="px-3 py-3.5">
                        <div className="flex items-center gap-3">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line-strong bg-elevated font-mono text-[11px] font-bold text-ink-primary">
                            {entry.initials}
                          </span>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-ink-primary">
                              {entry.displayName}
                            </span>
                            {entry.isCurrentUser ? (
                              <StatusBadge tone="accent">You · Demo</StatusBadge>
                            ) : null}
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-ink-secondary tabular-nums">
                        {entry.correctPredictions}/{entry.totalPredictions}
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-ink-secondary tabular-nums">
                        {entry.accuracyPercent}%
                      </td>
                      <td className="px-3 py-3.5 text-right">
                        {entry.streak > 0 ? (
                          <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-extra tabular-nums">
                            <Flame className="h-3.5 w-3.5" aria-hidden="true" />
                            {entry.streak}
                          </span>
                        ) : (
                          <span className="font-mono text-xs text-ink-muted">—</span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono text-base font-bold text-ink-primary tabular-nums">
                        {entry.points.toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile stacked rows */}
            <ul className="divide-y divide-line sm:hidden">
              {DEMO_LEADERBOARD.map((entry) => (
                <li
                  key={entry.userId}
                  className={cn(
                    'flex items-center justify-between gap-3 px-4 py-3.5',
                    entry.isCurrentUser && 'bg-accent-soft',
                  )}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="w-6 shrink-0 font-mono text-xs font-bold text-ink-muted tabular-nums">
                      #{entry.rank}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-ink-primary">
                        {entry.displayName}
                      </p>
                      <p className="font-mono text-[11px] text-ink-muted tabular-nums">
                        {entry.correctPredictions}/{entry.totalPredictions} ·{' '}
                        {entry.accuracyPercent}%
                      </p>
                    </div>
                  </div>
                  <p className="shrink-0 font-mono text-sm font-bold text-ink-primary tabular-nums">
                    {entry.points.toLocaleString()}
                  </p>
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}
