'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  FlaskConical,
  Radio,
  RefreshCw,
  Trophy,
} from 'lucide-react';
import type { LiveProviderStatus, RealMatchSummary } from '@krikbuzz/shared';
import { fetchLiveMatchesApi } from '@/lib/api/live';
import { cn } from '@/lib/cn';
import {
  Button,
  ButtonLink,
  Card,
  CardContent,
  EmptyState,
  LoadingSkeleton,
  StatusBadge,
} from '@/components/ui';

type MatchFilterTab = 'live' | 'upcoming' | 'recent';
type FormatFilter = 'all' | 'T20' | 'ODI' | 'TEST';
type CategoryFilter = 'all' | 'international' | 'domestic';

const FRESHNESS_TONE: Record<RealMatchSummary['freshnessStatus'], 'live' | 'warning' | 'neutral'> =
  {
    live: 'live',
    delayed: 'warning',
    stale: 'warning',
    syncing: 'neutral',
    completed: 'neutral',
    unavailable: 'neutral',
  };

function RealMatchCard({ match }: { readonly match: RealMatchSummary }) {
  return (
    <Link
      href={`/match/${encodeURIComponent(match.providerMatchId)}`}
      className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <Card
        tone="elevated"
        className="h-full transition-colors duration-150 group-hover:border-accent-border"
      >
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusBadge
                tone={FRESHNESS_TONE[match.freshnessStatus]}
                dot={match.freshnessStatus === 'live'}
                pulse={match.freshnessStatus === 'live'}
              >
                {match.freshnessStatus.toUpperCase()}
              </StatusBadge>
              <StatusBadge tone="neutral">{match.format}</StatusBadge>
            </div>
            {match.seriesName ? (
              <span className="truncate text-[11px] font-medium text-ink-muted">
                {match.seriesName}
              </span>
            ) : null}
          </div>

          <div className="space-y-2.5">
            {[match.homeTeam, match.awayTeam].map((team) => {
              const teamInnings = match.innings.filter((i) => i.teamId === team.id);
              const latest = teamInnings[teamInnings.length - 1];
              return (
                <div key={team.id} className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {team.logoUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={team.logoUrl}
                        alt={team.name}
                        className="h-6 w-6 rounded-full object-cover"
                      />
                    ) : (
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-line-strong bg-canvas font-mono text-[10px] font-bold text-ink-primary">
                        {team.shortName.slice(0, 3)}
                      </span>
                    )}
                    <span className="truncate text-sm font-semibold text-ink-primary">
                      {team.name}
                    </span>
                  </div>
                  <span className="shrink-0 font-mono text-sm font-bold text-ink-primary tabular-nums">
                    {latest ? `${latest.runs}/${latest.wickets} (${latest.overs})` : '—'}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="space-y-1 border-t border-line pt-3">
            <p className="text-xs font-medium text-accent">{match.statusText}</p>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted">
              <span className="truncate">{match.venue ?? 'Venue TBA'}</span>
              {match.startingAt ? (
                <span className="inline-flex shrink-0 items-center gap-1 font-mono">
                  <Calendar className="h-3 w-3" aria-hidden="true" />
                  {new Date(match.startingAt).toLocaleString(undefined, {
                    dateStyle: 'short',
                    timeStyle: 'short',
                  })}
                </span>
              ) : null}
            </div>
          </div>
        </CardContent>
      </Card>
    </Link>
  );
}

/**
 * Real-data-only homepage hub (ZERO mock or hardcoded matches).
 * Displays honest provider configuration state or "No live matches currently available".
 */
export function LiveMatchesHub() {
  const [tab, setTab] = useState<MatchFilterTab>('live');
  const [format, setFormat] = useState<FormatFilter>('all');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [matches, setMatches] = useState<readonly RealMatchSummary[]>([]);
  const [providerStatus, setProviderStatus] = useState<LiveProviderStatus | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMatches = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchLiveMatchesApi({
          filter: tab,
          format,
          category,
          ...(signal ? { signal } : {}),
        });
        setProviderStatus(res.providerStatus);
        setMatches(res.matches);
        setLastUpdatedAt(res.lastUpdatedAt);
      } catch (err) {
        if (signal?.aborted) return;
        setMatches([]);
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to reach live cricket data API. No fallback demo matches are shown.',
        );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [tab, format, category],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadMatches(controller.signal);
    return () => controller.abort();
  }, [loadMatches]);

  const emptyHeading =
    tab === 'live'
      ? 'No live matches currently available'
      : tab === 'upcoming'
        ? 'No upcoming matches available'
        : 'No recent match results available';

  return (
    <section className="mx-auto max-w-7xl space-y-8 px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
      {/* Header & Value Prop */}
      <div className="flex flex-col gap-5 border-b border-line pb-8 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-2xl space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              tone={providerStatus?.configured ? 'live' : 'warning'}
              dot={Boolean(providerStatus?.configured)}
              pulse={Boolean(providerStatus?.configured)}
            >
              {providerStatus?.configured
                ? `Real Feed · ${providerStatus.provider}`
                : 'Provider Setup Required'}
            </StatusBadge>
            <StatusBadge tone="neutral">Real Matches Only</StatusBadge>
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-ink-primary sm:text-4xl lg:text-5xl">
            Real-time cricket scores, verified data &amp; AI insights
          </h1>
          <p className="text-sm leading-relaxed text-ink-secondary sm:text-base">
            Follow ongoing international and franchise matches with live scorecards, ball-by-ball
            updates, over predictions, moderated fan chat, and verified AI match Q&amp;A.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void loadMatches()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Refresh
          </Button>
          <ButtonLink href="/predictions" variant="secondary" size="sm">
            Predictions
          </ButtonLink>
          <ButtonLink href="/ask" variant="primary" size="sm">
            Ask the Match
          </ButtonLink>
        </div>
      </div>

      {/* Honest Provider Configuration Notice */}
      {providerStatus && !providerStatus.configured ? (
        <div
          role="status"
          className="flex flex-col gap-3 rounded-xl border border-warning/40 bg-warning/10 p-5 sm:flex-row sm:items-start sm:justify-between"
        >
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden="true" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-ink-primary">
                Live Cricket Data Provider Not Configured
              </p>
              <p className="text-xs leading-relaxed text-ink-secondary">
                {providerStatus.message} Fake or synthetic matches are strictly disabled in Real
                Match Mode.
              </p>
            </div>
          </div>
          <ButtonLink
            href="/match/demo"
            variant="secondary"
            size="sm"
            className="shrink-0"
            rightIcon={<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Open Demo Mode
          </ButtonLink>
        </div>
      ) : null}

      {/* Match Discovery Controls */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label="Match status"
            className="inline-flex flex-wrap rounded-lg border border-line bg-surface p-1"
          >
            {(
              [
                { id: 'live', label: 'Live Matches', icon: Radio },
                { id: 'upcoming', label: 'Upcoming', icon: Calendar },
                { id: 'recent', label: 'Recent Results', icon: Trophy },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(item.id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors sm:px-3.5',
                    active
                      ? 'bg-accent text-accent-ink'
                      : 'text-ink-secondary hover:text-ink-primary',
                  )}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  {item.label}
                </button>
              );
            })}
          </div>

          {lastUpdatedAt ? (
            <span className="font-mono text-[11px] text-ink-muted">
              Synced: {new Date(lastUpdatedAt).toLocaleTimeString()}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(['all', 'international', 'domestic'] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={cn(
                'rounded-md border px-3 py-1 text-xs font-medium capitalize transition-colors',
                category === cat
                  ? 'border-accent-border bg-accent-soft text-accent'
                  : 'border-line bg-surface text-ink-secondary hover:text-ink-primary',
              )}
            >
              {cat === 'all' ? 'All Competitions' : cat}
            </button>
          ))}
          <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />
          {(['all', 'T20', 'ODI', 'TEST'] as const).map((fmt) => (
            <button
              key={fmt}
              type="button"
              onClick={() => setFormat(fmt)}
              className={cn(
                'rounded-md border px-3 py-1 text-xs font-medium transition-colors',
                format === fmt
                  ? 'border-accent-border bg-accent-soft text-accent'
                  : 'border-line bg-surface text-ink-secondary hover:text-ink-primary',
              )}
            >
              {fmt === 'all' ? 'All Formats' : fmt}
            </button>
          ))}
        </div>
      </div>

      {/* Matches Grid / Honest States */}
      {loading ? (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((idx) => (
            <Card key={idx} className="space-y-3 p-5">
              <LoadingSkeleton className="h-5 w-32" />
              <LoadingSkeleton className="h-6 w-full" />
              <LoadingSkeleton className="h-6 w-full" />
              <LoadingSkeleton className="h-4 w-2/3" />
            </Card>
          ))}
        </div>
      ) : error ? (
        <EmptyState
          icon={<AlertCircle className="h-5 w-5 text-warning" aria-hidden="true" />}
          title="Live cricket feed unavailable"
          description={error}
          action={
            <Button type="button" variant="secondary" size="sm" onClick={() => void loadMatches()}>
              Retry
            </Button>
          }
        />
      ) : matches.length === 0 ? (
        <EmptyState
          icon={<Radio className="h-5 w-5" aria-hidden="true" />}
          title={emptyHeading}
          description={
            providerStatus?.configured
              ? 'No provider-backed matches match your current filters right now.'
              : 'Add CRICKET_API_KEY on the API server to load real live, upcoming, and recent matches.'
          }
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {matches.map((match) => (
            <RealMatchCard key={match.providerMatchId} match={match} />
          ))}
        </div>
      )}

      {/* Clearly Separated Demo Simulator Sandbox */}
      <Card className="flex flex-col items-start justify-between gap-4 border-line-strong bg-surface/60 p-5 sm:flex-row sm:items-center">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-line-strong bg-canvas text-ink-secondary">
            <FlaskConical className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-semibold text-ink-primary">Demo Simulator Sandbox</p>
              <StatusBadge tone="demo">DEMO MODE</StatusBadge>
            </div>
            <p className="text-xs text-ink-muted">
              Isolated testing environment for trying the WebSocket engine, predictions, and AI Ask
              without real match data. Completely separated from Real Match Mode.
            </p>
          </div>
        </div>
        <ButtonLink
          href="/match/demo"
          variant="secondary"
          size="sm"
          rightIcon={<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          Launch Demo Mode
        </ButtonLink>
      </Card>
    </section>
  );
}
