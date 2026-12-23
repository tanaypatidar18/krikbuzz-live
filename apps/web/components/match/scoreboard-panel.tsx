import type { MockMatchCentreData, StreamConnectionState } from '@/data/mock/types';
import { Card, StatusBadge, TeamBadge } from '@/components/ui';
import { CONNECTION_META, ConnectionStatusBadge } from './connection-indicator';

export interface ScoreboardPanelProps {
  readonly data: MockMatchCentreData;
  readonly connectionState: StreamConnectionState;
  readonly isLiveData?: boolean;
  readonly isOfflineCached?: boolean;
  readonly lastSeq?: number;
}

export function ScoreboardPanel({
  data,
  connectionState,
  isLiveData = false,
  isOfflineCached = false,
  lastSeq,
}: ScoreboardPanelProps) {
  const { battingScore, firstInningsScore, homeVisual, awayVisual, partnership, inningsLabel } =
    data;
  const hasTarget = battingScore.targetRuns > 0;
  const targetProgress = hasTarget
    ? Math.min(100, Math.round((battingScore.runs / battingScore.targetRuns) * 100))
    : 0;

  return (
    <Card tone="elevated" className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-canvas/45 px-5 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <ConnectionStatusBadge state={connectionState} />
          <span className="text-xs font-medium text-ink-secondary">{inningsLabel}</span>
          {isLiveData && typeof lastSeq === 'number' ? (
            <span className="font-mono text-[11px] text-ink-muted tabular-nums">
              seq #{lastSeq}
            </span>
          ) : null}
        </div>
        <StatusBadge tone={isLiveData ? 'live' : isOfflineCached ? 'warning' : 'demo'}>
          {isLiveData
            ? 'Persisted Feed'
            : isOfflineCached
              ? 'Cached Snapshot'
              : 'Offline Preview Fixture'}
        </StatusBadge>
      </div>

      <div className="space-y-5 p-5 sm:p-6">
        <div className="grid gap-6 lg:grid-cols-12 lg:items-center">
          <div className="space-y-3 lg:col-span-7">
            <div className="flex items-center gap-3">
              <TeamBadge
                shortName={homeVisual.shortName}
                accentHex={homeVisual.accentHex}
                size="lg"
              />
              <div>
                <p className="text-base font-semibold text-ink-primary sm:text-lg">
                  {homeVisual.name}
                </p>
                <p className="text-xs text-ink-muted">
                  vs {awayVisual.name}
                  {(data.match.currentInningsNumber ?? 1) > 1 &&
                  (firstInningsScore.runs > 0 || firstInningsScore.overs !== '0.0')
                    ? ` · ${firstInningsScore.teamShortName} ${firstInningsScore.runs}/${firstInningsScore.wickets} (${firstInningsScore.overs})`
                    : ''}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 font-mono tabular-nums">
              <span className="text-4xl font-bold tracking-tight text-ink-primary sm:text-5xl">
                {battingScore.runs}/{battingScore.wickets}
              </span>
              <span className="text-lg font-medium text-ink-secondary sm:text-xl">
                ({battingScore.overs} ov)
              </span>
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:col-span-5 lg:grid-cols-2">
            <div className="rounded-lg border border-line bg-canvas/60 px-3.5 py-2.5">
              <dt className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                CRR
              </dt>
              <dd className="mt-0.5 font-mono text-lg font-bold text-ink-primary tabular-nums">
                {battingScore.runRate}
              </dd>
            </div>
            <div className="rounded-lg border border-line bg-canvas/60 px-3.5 py-2.5">
              <dt className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                REQ
              </dt>
              <dd className="mt-0.5 font-mono text-lg font-bold text-accent tabular-nums">
                {hasTarget ? battingScore.requiredRunRate : '—'}
              </dd>
            </div>
            <div className="rounded-lg border border-line bg-canvas/60 px-3.5 py-2.5">
              <dt className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                Target
              </dt>
              <dd className="mt-0.5 font-mono text-lg font-bold text-ink-primary tabular-nums">
                {hasTarget ? battingScore.targetRuns : '—'}
              </dd>
            </div>
            <div className="rounded-lg border border-line bg-canvas/60 px-3.5 py-2.5">
              <dt className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                P&apos;ship
              </dt>
              <dd className="mt-0.5 font-mono text-sm font-semibold text-ink-primary tabular-nums">
                {partnership}
              </dd>
            </div>
          </dl>
        </div>

        {hasTarget ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-accent">{battingScore.equation}</span>
              <span className="font-mono text-ink-muted tabular-nums">
                {targetProgress}% of target reached
              </span>
            </div>
            <div
              role="progressbar"
              aria-valuenow={targetProgress}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Target chase progress"
              className="h-2 w-full overflow-hidden rounded-full bg-canvas"
            >
              <div
                className="h-full rounded-full bg-accent transition-all duration-300"
                style={{ width: `${targetProgress}%` }}
              />
            </div>
          </div>
        ) : (
          <p className="text-xs font-medium text-ink-secondary">{battingScore.equation}</p>
        )}

        {connectionState !== 'connected' ? (
          <p className="rounded-lg border border-line-strong bg-canvas/60 px-3.5 py-2 text-xs text-ink-secondary">
            {CONNECTION_META[connectionState].description}
          </p>
        ) : null}
      </div>
    </Card>
  );
}
