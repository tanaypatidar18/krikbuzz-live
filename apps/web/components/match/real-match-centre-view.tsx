'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, ArrowLeft, MapPin, RefreshCw, Users } from 'lucide-react';
import {
  fetchRealBallsApi,
  fetchRealPlayingXIApi,
  fetchRealScorecardApi,
  type RealDelivery,
  type RealPlayingXIPlayer,
  type RealScorecardResponse,
} from '@/lib/api/live';
import { cn } from '@/lib/cn';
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

type MatchTab = 'scorecard' | 'balls' | 'playing-xi';

export function RealMatchCentreView({ providerMatchId }: { readonly providerMatchId: string }) {
  const [tab, setTab] = useState<MatchTab>('scorecard');
  const [scorecard, setScorecard] = useState<RealScorecardResponse | null>(null);
  const [balls, setBalls] = useState<readonly RealDelivery[]>([]);
  const [playingXI, setPlayingXI] = useState<readonly RealPlayingXIPlayer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const [sc, b, xi] = await Promise.all([
          fetchRealScorecardApi(providerMatchId, signal),
          fetchRealBallsApi(providerMatchId, signal).catch(() => []),
          fetchRealPlayingXIApi(providerMatchId, signal).catch(() => []),
        ]);
        setScorecard(sc);
        setBalls(b);
        setPlayingXI(xi);
      } catch (err) {
        if (signal?.aborted) return;
        setScorecard(null);
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load real match details from the cricket data provider.',
        );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [providerMatchId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => controller.abort();
  }, [loadAll]);

  if (loading) {
    return (
      <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
        <LoadingSkeleton className="h-10 w-2/3" />
        <LoadingSkeleton className="h-40 w-full" />
        <LoadingSkeleton className="h-64 w-full" />
      </div>
    );
  }

  if (error || !scorecard) {
    return (
      <div className="mx-auto max-w-4xl space-y-6 px-4 py-12 sm:px-6 lg:px-8">
        <ButtonLink
          href="/"
          variant="ghost"
          size="sm"
          leftIcon={<ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          Back to Live Matches
        </ButtonLink>
        <EmptyState
          icon={<AlertCircle className="h-5 w-5 text-warning" aria-hidden="true" />}
          title="Real match data unavailable"
          description={
            error ??
            'This match could not be loaded from the cricket data provider. No fallback demo data is shown.'
          }
          action={
            <Button type="button" variant="secondary" size="sm" onClick={() => void loadAll()}>
              Retry
            </Button>
          }
        />
      </div>
    );
  }

  const { match, batting, bowling, fallOfWickets } = scorecard;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
      <div className="flex flex-col gap-4 border-b border-line pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              tone={match.freshnessStatus === 'live' ? 'live' : 'warning'}
              dot={match.freshnessStatus === 'live'}
              pulse={match.freshnessStatus === 'live'}
            >
              {match.freshnessStatus.toUpperCase()}
            </StatusBadge>
            <StatusBadge tone="neutral">{match.format}</StatusBadge>
            <StatusBadge tone="accent">Provider: {match.provider}</StatusBadge>
            {match.venue ? (
              <span className="inline-flex items-center gap-1 text-xs text-ink-muted">
                <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                {match.venue}
              </span>
            ) : null}
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-ink-primary sm:text-3xl">
            {match.name}
          </h1>
          <p className="text-sm text-ink-secondary">
            {match.seriesName ? `${match.seriesName} · ` : ''}
            {match.tossSummary ?? match.statusText}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {match.providerUpdatedAt ? (
            <span className="font-mono text-[11px] text-ink-muted">
              Updated: {new Date(match.providerUpdatedAt).toLocaleString()}
            </span>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void loadAll()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* Innings Summary Bar */}
      <Card tone="elevated" className="p-5 sm:p-6">
        <div className="grid gap-4 sm:grid-cols-2">
          {match.innings.length === 0 ? (
            <p className="text-sm text-ink-muted">No innings scored yet.</p>
          ) : (
            match.innings.map((inn) => (
              <div
                key={inn.inningsNumber}
                className="flex items-center justify-between gap-4 rounded-lg border border-line bg-canvas/60 px-4 py-3"
              >
                <div>
                  <p className="text-xs font-medium text-ink-muted">Innings {inn.inningsNumber}</p>
                  <p className="text-base font-semibold text-ink-primary">{inn.teamName}</p>
                </div>
                <p className="font-mono text-2xl font-bold text-ink-primary tabular-nums">
                  {inn.runs}/{inn.wickets}{' '}
                  <span className="text-sm font-medium text-ink-secondary">({inn.overs})</span>
                </p>
              </div>
            ))
          )}
        </div>
        <p className="mt-4 text-sm font-medium text-accent">{match.statusText}</p>
      </Card>

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Real match sections"
        className="inline-flex rounded-lg border border-line bg-surface p-1"
      >
        {(
          [
            { id: 'scorecard', label: 'Scorecard' },
            { id: 'balls', label: `Ball-by-Ball (${balls.length})` },
            { id: 'playing-xi', label: `Playing XI (${playingXI.length})` },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={cn(
              'rounded-md px-4 py-1.5 text-xs font-semibold transition-colors',
              tab === item.id
                ? 'bg-accent text-accent-ink'
                : 'text-ink-secondary hover:text-ink-primary',
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'scorecard' ? (
        <div className="space-y-6">
          <Card className="overflow-hidden">
            <CardHeader title="Batting" description="Provider-verified batting figures" />
            {batting.length === 0 ? (
              <CardContent>
                <p className="text-xs text-ink-muted">Batting scorecard not yet available.</p>
              </CardContent>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-line bg-canvas/45 text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                    <tr>
                      <th className="px-5 py-3">Batter</th>
                      <th className="px-3 py-3 text-right">R</th>
                      <th className="px-3 py-3 text-right">B</th>
                      <th className="px-3 py-3 text-right">4s</th>
                      <th className="px-3 py-3 text-right">6s</th>
                      <th className="px-5 py-3 text-right">SR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {batting.map((b) => (
                      <tr key={`${b.inningsNumber}-${b.playerId}`}>
                        <td className="px-5 py-3">
                          <p className="font-medium text-ink-primary">
                            {b.name} {b.isOnStrike ? '*' : ''}
                          </p>
                          <p className="text-xs text-ink-muted">
                            {b.dismissal ?? (b.isNotOut ? 'Not out' : '')}
                          </p>
                        </td>
                        <td className="px-3 py-3 text-right font-mono font-bold tabular-nums">
                          {b.runs}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-ink-secondary tabular-nums">
                          {b.balls}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-ink-secondary tabular-nums">
                          {b.fours}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-ink-secondary tabular-nums">
                          {b.sixes}
                        </td>
                        <td className="px-5 py-3 text-right font-mono text-ink-secondary tabular-nums">
                          {b.strikeRate.toFixed(1)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card className="overflow-hidden">
            <CardHeader title="Bowling" description="Provider-verified bowling figures" />
            {bowling.length === 0 ? (
              <CardContent>
                <p className="text-xs text-ink-muted">Bowling scorecard not yet available.</p>
              </CardContent>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-line bg-canvas/45 text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                    <tr>
                      <th className="px-5 py-3">Bowler</th>
                      <th className="px-3 py-3 text-right">O</th>
                      <th className="px-3 py-3 text-right">M</th>
                      <th className="px-3 py-3 text-right">R</th>
                      <th className="px-3 py-3 text-right">W</th>
                      <th className="px-3 py-3 text-right">WD</th>
                      <th className="px-3 py-3 text-right">NB</th>
                      <th className="px-5 py-3 text-right">ECON</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {bowling.map((bw) => (
                      <tr key={`${bw.inningsNumber}-${bw.playerId}`}>
                        <td className="px-5 py-3 font-medium text-ink-primary">{bw.name}</td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums">{bw.overs}</td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums">
                          {bw.maidens}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums">
                          {bw.runsConceded}
                        </td>
                        <td className="px-3 py-3 text-right font-mono font-bold tabular-nums">
                          {bw.wickets}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-ink-muted tabular-nums">
                          {bw.wides}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-ink-muted tabular-nums">
                          {bw.noBalls}
                        </td>
                        <td className="px-5 py-3 text-right font-mono text-ink-secondary tabular-nums">
                          {bw.economy.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {fallOfWickets.length > 0 ? (
            <Card>
              <CardHeader title="Fall of Wickets" />
              <CardContent className="flex flex-wrap gap-2">
                {fallOfWickets.map((f) => (
                  <span
                    key={`${f.inningsNumber}-${f.wicketNumber}`}
                    className="rounded-lg border border-line bg-canvas/60 px-3 py-1.5 font-mono text-xs text-ink-secondary tabular-nums"
                  >
                    <strong className="text-ink-primary">
                      {f.score}-{f.wicketNumber}
                    </strong>{' '}
                    ({f.batter}, {f.over} ov)
                  </span>
                ))}
              </CardContent>
            </Card>
          ) : null}
        </div>
      ) : tab === 'balls' ? (
        <Card>
          <CardHeader
            title="Ball-by-Ball Deliveries"
            description="Provider-verified delivery log (no simulated events)"
          />
          <CardContent className="space-y-2.5">
            {balls.length === 0 ? (
              <p className="text-xs text-ink-muted">
                No delivery-level events supplied by the provider for this match yet.
              </p>
            ) : (
              [...balls].reverse().map((b) => (
                <div
                  key={b.sourceEventId}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-canvas/55 px-4 py-3 text-xs"
                >
                  <div className="space-y-0.5">
                    <p className="font-semibold text-ink-primary">
                      {b.bowler} to {b.batter}
                    </p>
                    {b.commentaryText ? (
                      <p className="text-ink-secondary">{b.commentaryText}</p>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2 font-mono tabular-nums">
                    <span className="text-ink-muted">
                      {b.overNumber}.{b.ballNumber}
                    </span>
                    <StatusBadge
                      tone={b.isWicket ? 'warning' : b.totalRuns >= 4 ? 'live' : 'neutral'}
                    >
                      {b.isWicket ? 'W' : `${b.totalRuns}`}
                    </StatusBadge>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader
            title="Playing XI"
            description="Official lineups supplied by provider"
            action={<Users className="h-4 w-4 text-accent" aria-hidden="true" />}
          />
          <CardContent>
            {playingXI.length === 0 ? (
              <p className="text-xs text-ink-muted">Playing XI not yet announced.</p>
            ) : (
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {playingXI.map((p) => (
                  <div
                    key={`${p.teamId}-${p.playerId}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-line bg-canvas/55 px-3.5 py-2.5 text-xs"
                  >
                    <div>
                      <p className="font-semibold text-ink-primary">
                        {p.name}
                        {p.isCaptain ? ' (c)' : ''}
                        {p.isWicketkeeper ? ' (wk)' : ''}
                      </p>
                      <p className="text-ink-muted">
                        {p.teamName}
                        {p.role ? ` · ${p.role}` : ''}
                      </p>
                    </div>
                    {p.isSubstitute ? <StatusBadge tone="neutral">SUB</StatusBadge> : null}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
