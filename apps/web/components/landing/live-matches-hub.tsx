'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, ArrowRight, RefreshCw } from 'lucide-react';
import { fetchMatchesList, type ApiMatchScoreboard } from '@/lib/api/matches';
import {
  Button,
  ButtonLink,
  Card,
  CardContent,
  EmptyState,
  LoadingSkeleton,
  StatusBadge,
} from '@/components/ui';

function getTeamInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((part) => part.length > 0);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}`.toUpperCase();
  }
  return name.slice(0, 3).toUpperCase();
}

function getLatestInningsForTeam(match: ApiMatchScoreboard, teamName: string) {
  const matching = match.innings.filter((inn) => inn.battingTeam === teamName);
  return matching[matching.length - 1] ?? null;
}

function getStatusBadge(status: ApiMatchScoreboard['status']): {
  tone: 'live' | 'warning' | 'neutral';
  label: string;
  pulse: boolean;
} {
  switch (status) {
    case 'live':
      return { tone: 'live', label: 'LIVE', pulse: true };
    case 'innings_break':
      return { tone: 'warning', label: 'INNINGS BREAK', pulse: false };
    case 'paused':
      return { tone: 'warning', label: 'PAUSED', pulse: false };
    case 'completed':
      return { tone: 'neutral', label: 'COMPLETED', pulse: false };
    case 'abandoned':
      return { tone: 'neutral', label: 'ABANDONED', pulse: false };
    default:
      return { tone: 'neutral', label: 'SCHEDULED', pulse: false };
  }
}

function DemoMatchCard({ match }: { readonly match: ApiMatchScoreboard }) {
  const href = match.slug === 'demo' ? '/match/demo' : `/match/${encodeURIComponent(match.id)}`;
  const badge = getStatusBadge(match.status);
  const scoreLine = match.currentScore
    ? `${match.currentScore.runs}/${match.currentScore.wickets}`
    : '0/0';
  const oversLine = match.currentScore ? `${match.currentScore.overs} ov` : '0.0 ov';
  const summaryLine =
    match.resultSummary ??
    (match.currentScore
      ? `${match.currentScore.battingTeam} · CRR ${match.currentScore.runRate.toFixed(2)} · Innings ${match.currentInnings}`
      : `${match.oversPerInnings}-over simulated match · live ball-by-ball updates`);

  return (
    <Card tone="elevated" className="border-accent-border/60">
      <CardContent className="space-y-6 p-6 sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={badge.tone} dot pulse={badge.pulse}>
              {badge.label}
            </StatusBadge>
            <StatusBadge tone="demo">DEMO</StatusBadge>
            <StatusBadge tone="neutral">{match.oversPerInnings} OV</StatusBadge>
          </div>
          <span className="font-mono text-xs text-ink-muted">seq #{match.lastSeq}</span>
        </div>

        <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 flex-1 space-y-3">
            <Link
              href={href}
              className="block rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <h2 className="text-xl font-bold tracking-tight text-ink-primary transition-colors hover:text-accent sm:text-2xl">
                {match.name}
              </h2>
            </Link>

            <div className="space-y-2.5 pt-1">
              {[match.homeTeam, match.awayTeam].map((teamName) => {
                const innings = getLatestInningsForTeam(match, teamName);
                const hasBatted = innings && innings.status !== 'not_started';
                const isBattingNow =
                  match.currentScore?.battingTeam === teamName && match.status === 'live';

                return (
                  <div key={teamName} className="flex items-center justify-between gap-4">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line-strong bg-canvas font-mono text-[10px] font-bold text-ink-primary">
                        {getTeamInitials(teamName)}
                      </span>
                      <span className="truncate text-sm font-semibold text-ink-primary sm:text-base">
                        {teamName}
                      </span>
                      {isBattingNow ? (
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                      ) : null}
                    </div>
                    <span className="shrink-0 font-mono text-sm font-bold text-ink-primary tabular-nums sm:text-base">
                      {hasBatted ? `${innings.runs}/${innings.wickets} (${innings.overs} ov)` : '—'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex shrink-0 flex-col items-start gap-4 border-t border-line pt-5 lg:items-end lg:border-l lg:border-t-0 lg:pl-7 lg:pt-0">
            <div className="lg:text-right">
              <p className="font-mono text-3xl font-bold tracking-tight text-ink-primary tabular-nums sm:text-4xl">
                {scoreLine}
              </p>
              <p className="font-mono text-xs font-medium text-accent tabular-nums">{oversLine}</p>
            </div>
            <ButtonLink
              href={href}
              variant="primary"
              size="md"
              rightIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
            >
              Open Match Centre
            </ButtonLink>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4 text-xs">
          <p className="font-medium text-accent">{summaryLine}</p>
          <span className="text-ink-muted">Live database &amp; WebSocket feed</span>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Homepage live match hub backed directly by `GET /api/matches`.
 * Features the built-in always-live `demo` simulated match centre.
 */
export function LiveMatchesHub() {
  const [matches, setMatches] = useState<readonly ApiMatchScoreboard[]>([]);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMatches = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const list = await fetchMatchesList(signal);
      if (signal?.aborted) return;
      const demoMatch = list.find((m) => m.slug === 'demo') ?? list[0];
      setMatches(demoMatch ? [demoMatch] : []);
      setLastUpdatedAt(new Date().toISOString());
    } catch (err) {
      if (signal?.aborted) return;
      setMatches([]);
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to reach the live match API. Start the backend server and retry.',
      );
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadMatches(controller.signal);
    return () => controller.abort();
  }, [loadMatches]);

  return (
    <section className="mx-auto max-w-7xl space-y-8 px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
      {/* Header & Value Prop */}
      <div className="flex flex-col gap-5 border-b border-line pb-8 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-2xl space-y-3">
          <h1 className="text-3xl font-bold tracking-tight text-ink-primary sm:text-4xl lg:text-5xl">
            Real-time cricket scores, verified data &amp; AI insights
          </h1>
          <p className="text-sm leading-relaxed text-ink-secondary sm:text-base">
            Follow the always-live demo match with real-time ball-by-ball updates, over predictions,
            moderated fan chat, and AI match Q&amp;A.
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

      {/* Live Demo Match Card / Honest States */}
      <div className="space-y-3">
        {lastUpdatedAt ? (
          <div className="flex justify-end">
            <span className="font-mono text-[11px] text-ink-muted">
              Synced: {new Date(lastUpdatedAt).toLocaleTimeString()}
            </span>
          </div>
        ) : null}

        {loading ? (
          <Card className="space-y-4 p-6">
            <div className="flex gap-2">
              <LoadingSkeleton className="h-5 w-16" />
              <LoadingSkeleton className="h-5 w-16" />
            </div>
            <LoadingSkeleton className="h-7 w-72 max-w-full" />
            <LoadingSkeleton className="h-6 w-full" />
            <LoadingSkeleton className="h-6 w-full" />
            <LoadingSkeleton className="h-10 w-44" />
          </Card>
        ) : error ? (
          <EmptyState
            icon={<AlertCircle className="h-5 w-5 text-warning" aria-hidden="true" />}
            title="Live match feed unavailable"
            description={error}
            action={
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => void loadMatches()}
                >
                  Retry
                </Button>
                <ButtonLink
                  href="/match/demo"
                  variant="primary"
                  size="sm"
                  rightIcon={<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  Open Match Centre
                </ButtonLink>
              </div>
            }
          />
        ) : matches.length === 0 ? (
          <EmptyState
            icon={<AlertCircle className="h-5 w-5" aria-hidden="true" />}
            title="No matches available yet"
            description="Start the API server to initialize the always-live demo match."
            action={
              <ButtonLink
                href="/match/demo"
                variant="primary"
                size="sm"
                rightIcon={<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                Open Match Centre
              </ButtonLink>
            }
          />
        ) : (
          <div className="space-y-4">
            {matches.map((match) => (
              <DemoMatchCard key={match.id} match={match} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
