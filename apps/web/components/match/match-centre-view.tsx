'use client';

import { useMemo } from 'react';
import { MapPin, Mic, RefreshCw, Target } from 'lucide-react';
import type { BallEvent } from '@krikbuzz/shared';
import { DEMO_MATCH_DATA } from '@/data/mock/match';
import type {
  MockBatterStat,
  MockBowlerStat,
  MockMatchCentreData,
  MockOverSummary,
} from '@/data/mock/types';
import { useMatchStream } from '@/hooks/use-match-stream';
import type { ApiBallRecord, ApiMatchScoreboard } from '@/lib/api/matches';
import { DemoBanner } from '@/components/layout/demo-banner';
import { InstallAppButton, WicketAlertsToggle } from '@/components/pwa/pwa-controls';
import { Button, ButtonLink, EmptyState, StatusBadge } from '@/components/ui';
import { BattingTable, BowlingTable } from './batting-bowling-tables';
import { ConnectionStatusBadge } from './connection-indicator';
import { LiveAiSidebar } from './live-ai-sidebar';
import { RecentDeliveriesPanel } from './recent-deliveries';
import { ScoreboardPanel } from './scoreboard-panel';

function teamShortName(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}`.toUpperCase();
  }
  return name.slice(0, 3).toUpperCase();
}

function mapApiBallsToOvers(balls: readonly ApiBallRecord[]): MockOverSummary[] {
  const groups = new Map<number, ApiBallRecord[]>();
  for (const ball of balls) {
    const existing = groups.get(ball.overNumber) ?? [];
    existing.push(ball);
    groups.set(ball.overNumber, existing);
  }

  return Array.from(groups.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([overNumber, list]) => {
      const ordered = [...list].sort((a, b) => a.seq - b.seq);
      const deliveries: BallEvent[] = ordered.map((b) => ({
        id: b.id,
        matchId: b.matchId,
        inningsId: b.inningsId,
        sequenceNumber: b.seq,
        overNumber: b.overNumber,
        ballInOver: b.ballNumber,
        isLegalDelivery: b.isLegal,
        batsmanRuns: b.runsBat,
        extraType: b.extraType,
        extraRuns: b.extras,
        totalRuns: b.totalRuns,
        isWicket: b.isWicket,
        strikerName: b.batter,
        bowlerName: b.bowler,
        createdAt: b.createdAt,
      }));
      const runsInOver = ordered.reduce((acc, b) => acc + b.totalRuns, 0);
      const wicketsInOver = ordered.filter(
        (b) => b.isWicket && b.wicketType !== 'retired_hurt',
      ).length;
      return {
        overNumber: overNumber + 1,
        bowlerName: ordered[ordered.length - 1]?.bowler ?? 'Bowler',
        runsInOver,
        wicketsInOver,
        scoreAfterOver: `seq #${ordered[ordered.length - 1]?.seq ?? 0}`,
        deliveries,
      };
    });
}

function mapLiveScoreboardToView(
  board: ApiMatchScoreboard,
  liveBalls: readonly ApiBallRecord[],
): MockMatchCentreData {
  const activeInnings =
    board.innings.find((i) => i.inningsNumber === board.currentInnings) ?? board.innings[0];
  const firstInnings = board.innings.find((i) => i.inningsNumber === 1);
  const battingName = activeInnings?.battingTeam ?? board.homeTeam;
  const bowlingName = activeInnings?.bowlingTeam ?? board.awayTeam;

  const batters: MockBatterStat[] = (activeInnings?.batters ?? []).map((b, idx) => ({
    id: `${b.name}-${idx}`,
    name: b.name,
    roleTag: '',
    isOnStrike: b.isOnStrike,
    runs: b.runs,
    balls: b.balls,
    fours: b.fours,
    sixes: b.sixes,
    strikeRate: b.strikeRate.toFixed(1),
    status: b.status === 'batting' ? 'batting' : 'out',
    ...(b.dismissal ? { dismissal: b.dismissal } : {}),
  }));

  const bowlers: MockBowlerStat[] = (activeInnings?.bowlers ?? []).map((b, idx) => ({
    id: `${b.name}-${idx}`,
    name: b.name,
    isCurrent: b.isCurrent,
    overs: b.overs,
    maidens: b.maidens,
    runs: b.runsConceded,
    wickets: b.wickets,
    economy: b.economy.toFixed(2),
  }));

  const equation =
    board.resultSummary ??
    (board.targetRuns !== null && board.requiredRuns !== null && board.ballsRemaining !== null
      ? `${battingName} need ${board.requiredRuns} runs in ${board.ballsRemaining} balls`
      : board.status === 'scheduled'
        ? 'Match scheduled — waiting for admin simulator tick.'
        : board.status === 'innings_break'
          ? 'Innings break — second innings starts on next delivery.'
          : `${battingName} batting first (${board.oversPerInnings} overs)`);

  return {
    match: {
      ...DEMO_MATCH_DATA.match,
      id: board.id,
      title: board.name,
      oversPerInnings: board.oversPerInnings,
      status: board.status,
      currentInningsNumber: board.currentInnings,
      homeTeam: {
        id: 'home',
        name: board.homeTeam,
        shortName: teamShortName(board.homeTeam),
      },
      awayTeam: {
        id: 'away',
        name: board.awayTeam,
        shortName: teamShortName(board.awayTeam),
      },
    },
    homeVisual: {
      id: 'batting',
      name: battingName,
      shortName: teamShortName(battingName),
      city: '',
      accentHex: '#22c55e',
    },
    awayVisual: {
      id: 'bowling',
      name: bowlingName,
      shortName: teamShortName(bowlingName),
      city: '',
      accentHex: '#38bdf8',
    },
    tossSummary: `${board.oversPerInnings}-over match · live database source`,
    inningsLabel: `Innings ${board.currentInnings}`,
    battingScore: {
      teamId: 'batting',
      teamShortName: teamShortName(battingName),
      runs: activeInnings?.runs ?? 0,
      wickets: activeInnings?.wickets ?? 0,
      overs: activeInnings?.overs ?? '0.0',
      runRate: (activeInnings?.runRate ?? 0).toFixed(2),
      targetRuns: board.targetRuns ?? 0,
      requiredRunRate: board.requiredRunRate !== null ? board.requiredRunRate.toFixed(2) : '—',
      equation,
    },
    firstInningsScore: {
      teamShortName: teamShortName(firstInnings?.battingTeam ?? board.awayTeam),
      runs: firstInnings?.runs ?? 0,
      wickets: firstInnings?.wickets ?? 0,
      overs: firstInnings?.overs ?? '0.0',
    },
    partnership: activeInnings && activeInnings.wickets < board.maxWickets ? 'Active' : '—',
    batters,
    bowlers,
    recentOvers: mapApiBallsToOvers(liveBalls.length > 0 ? liveBalls : board.recentDeliveries),
    aiCommentary: DEMO_MATCH_DATA.aiCommentary,
  };
}

export function MatchCentreView() {
  const {
    connectionState,
    scoreboard,
    liveBalls,
    lastSeq,
    error,
    hasLiveData,
    isOfflineCached,
    lastSyncedAt,
    connectedCount,
    retry,
  } = useMatchStream('demo');

  const formattedSyncTime = lastSyncedAt
    ? new Date(lastSyncedAt).toLocaleString(undefined, {
        dateStyle: 'short',
        timeStyle: 'medium',
      })
    : null;

  const viewData = useMemo(() => {
    if (scoreboard) {
      return mapLiveScoreboardToView(scoreboard, liveBalls);
    }
    return DEMO_MATCH_DATA;
  }, [scoreboard, liveBalls]);

  const { match, batters, bowlers, recentOvers, tossSummary } = viewData;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
      {/* Match Header */}
      <div className="flex flex-col gap-4 border-b border-line pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              tone={
                hasLiveData && match.status === 'live'
                  ? 'live'
                  : isOfflineCached
                    ? 'warning'
                    : 'neutral'
              }
              dot={hasLiveData && match.status === 'live'}
              pulse={hasLiveData && match.status === 'live'}
            >
              {hasLiveData
                ? match.status.replace('_', ' ')
                : isOfflineCached
                  ? 'offline (cached)'
                  : 'offline preview'}
            </StatusBadge>
            <StatusBadge tone="neutral">{match.format}</StatusBadge>
            {!hasLiveData && !isOfflineCached ? (
              <span className="inline-flex items-center gap-1 text-xs text-ink-muted">
                <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                {match.venue}
              </span>
            ) : null}
            {isOfflineCached && formattedSyncTime ? (
              <span className="font-mono text-xs text-ink-muted">
                Last synced: {formattedSyncTime}
              </span>
            ) : null}
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-ink-primary sm:text-3xl">
            {match.homeTeam.name} vs {match.awayTeam.name}
          </h1>
          <p className="text-sm text-ink-secondary">
            {match.title} · {tossSummary}
          </p>
        </div>

        <div className="flex flex-col items-start gap-3 lg:items-end">
          <div className="flex flex-wrap items-center gap-2">
            <ConnectionStatusBadge state={connectionState} />
            <InstallAppButton />
            <WicketAlertsToggle matchId="demo" refreshKey={connectedCount} />
            {connectionState === 'disconnected' ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={retry}
                leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                Retry Connection
              </Button>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            <ButtonLink
              href="/predictions"
              variant="secondary"
              size="sm"
              leftIcon={<Target className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              Predict Next Over
            </ButtonLink>
            <ButtonLink
              href="/ask"
              variant="secondary"
              size="sm"
              leftIcon={<Mic className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              Voice Ask
            </ButtonLink>
            <ButtonLink href="/ask" variant="primary" size="sm">
              Ask the Match
            </ButtonLink>
          </div>
        </div>
      </div>

      {hasLiveData ? (
        <div
          role="status"
          className="rounded-lg border border-line-strong bg-surface/70 px-4 py-2.5 text-xs text-ink-secondary"
        >
          <strong className="font-semibold text-warning">DEMO MODE:</strong> Isolated local
          simulator match backed by PostgreSQL + WebSocket replay. Not a real live cricket fixture.
        </div>
      ) : isOfflineCached ? (
        <div
          role="status"
          className="rounded-lg border border-warning/40 bg-warning/10 px-4 py-2.5 text-xs text-ink-primary"
        >
          <strong className="font-semibold text-warning">OFFLINE (CACHED):</strong> Displaying last
          synced public scorecard snapshot
          {formattedSyncTime ? ` from ${formattedSyncTime}` : ''}. Live updates resume automatically
          when connectivity returns.
        </div>
      ) : (
        <DemoBanner
          message={
            error
              ? `${error} Offline Preview Fixture shown because no cached scorecard snapshot is available yet.`
              : 'Connecting to the isolated demo API + WebSocket stream. Offline Preview Fixture shown until the backend responds.'
          }
        />
      )}

      {/* Main Broadcast Scoreboard */}
      <ScoreboardPanel
        data={viewData}
        connectionState={connectionState}
        isLiveData={hasLiveData}
        isOfflineCached={isOfflineCached}
        lastSeq={lastSeq}
      />

      {/* Two-column Match Centre grid */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-8">
          {recentOvers.length > 0 ? (
            <RecentDeliveriesPanel overs={recentOvers} />
          ) : (
            <EmptyState
              title="No deliveries bowled yet"
              description="The match is persisted in PostgreSQL and awaiting its first simulated delivery."
            />
          )}
          <BattingTable batters={batters} />
          <BowlingTable bowlers={bowlers} />
        </div>

        <aside className="lg:col-span-4" aria-label="AI commentary and summary sidebar">
          <LiveAiSidebar
            matchId="demo"
            hasLiveData={hasLiveData}
            isOfflineCached={isOfflineCached}
          />
        </aside>
      </div>
    </div>
  );
}
