'use client';

import { useState } from 'react';
import { MapPin, Target } from 'lucide-react';
import { DEMO_MATCH_DATA } from '@/data/mock/match';
import type { ConnectionState } from '@/data/mock/types';
import { DemoBanner } from '@/components/layout/demo-banner';
import { ButtonLink, StatusBadge } from '@/components/ui';
import { BattingTable, BowlingTable } from './batting-bowling-tables';
import { CommentaryPanel } from './commentary-panel';
import { ConnectionStatePreview } from './connection-indicator';
import { RecentDeliveriesPanel } from './recent-deliveries';
import { ScoreboardPanel } from './scoreboard-panel';

export function MatchCentreView() {
  const [connectionState, setConnectionState] = useState<ConnectionState>('live');
  const { match, batters, bowlers, recentOvers, aiCommentary, tossSummary } = DEMO_MATCH_DATA;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
      {/* Match Header */}
      <div className="flex flex-col gap-4 border-b border-line pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone="live" dot pulse>
              {match.status}
            </StatusBadge>
            <StatusBadge tone="neutral">{match.format}</StatusBadge>
            <span className="inline-flex items-center gap-1 text-xs text-ink-muted">
              <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
              {match.venue}
            </span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-ink-primary sm:text-3xl">
            {match.homeTeam.name} vs {match.awayTeam.name}
          </h1>
          <p className="text-sm text-ink-secondary">
            {match.title} · {tossSummary}
          </p>
        </div>

        <div className="flex flex-col items-start gap-3 lg:items-end">
          <ConnectionStatePreview value={connectionState} onChange={setConnectionState} />
          <div className="flex flex-wrap gap-2">
            <ButtonLink
              href="/predictions"
              variant="secondary"
              size="sm"
              leftIcon={<Target className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              Predict Next Over
            </ButtonLink>
            <ButtonLink href="/ask" variant="primary" size="sm">
              Ask the Match
            </ButtonLink>
          </div>
        </div>
      </div>

      <DemoBanner message="All scores, player stats, deliveries, and commentary on this page are fictional demo fixtures. Real API + WebSocket updates connect in Phases 3–5." />

      {/* Main Broadcast Scoreboard */}
      <ScoreboardPanel data={DEMO_MATCH_DATA} connectionState={connectionState} />

      {/* Two-column Match Centre grid */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-8">
          <RecentDeliveriesPanel overs={recentOvers} />
          <BattingTable batters={batters} />
          <BowlingTable bowlers={bowlers} />
        </div>

        <aside className="lg:col-span-4" aria-label="AI commentary sidebar">
          <CommentaryPanel entries={aiCommentary} />
        </aside>
      </div>
    </div>
  );
}
