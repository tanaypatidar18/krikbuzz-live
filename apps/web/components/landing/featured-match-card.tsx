import { ArrowUpRight, MapPin } from 'lucide-react';
import { DEMO_MATCH_DATA } from '@/data/mock/match';
import { ButtonLink, Card, SectionHeading, StatusBadge, TeamBadge } from '@/components/ui';

export function FeaturedMatchCard() {
  const { match, homeVisual, awayVisual, battingScore, firstInningsScore, tossSummary } =
    DEMO_MATCH_DATA;

  return (
    <section className="mx-auto max-w-7xl px-4 py-14 sm:px-6 sm:py-16 lg:px-8">
      <SectionHeading
        eyebrow="Featured Match"
        title="Inside the match centre"
        description="A live-layout preview populated with clearly marked demo match data until Phase 3–4 API and WebSocket services connect."
      />

      <Card tone="elevated" className="mt-7 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-canvas/40 px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <StatusBadge tone="live" dot pulse>
              Live · Demo
            </StatusBadge>
            <span className="text-xs font-semibold text-ink-primary">{match.title}</span>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
            <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
            {match.venue}
          </span>
        </div>

        <div className="grid gap-6 p-5 sm:p-6 lg:grid-cols-12 lg:items-center">
          <div className="space-y-4 lg:col-span-6">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <TeamBadge
                  shortName={homeVisual.shortName}
                  accentHex={homeVisual.accentHex}
                  size="lg"
                />
                <div>
                  <p className="text-base font-semibold text-ink-primary">{homeVisual.name}</p>
                  <p className="text-xs text-accent">Batting</p>
                </div>
              </div>
              <div className="text-right font-mono tabular-nums">
                <p className="text-2xl font-bold text-ink-primary sm:text-3xl">
                  {battingScore.runs}/{battingScore.wickets}
                </p>
                <p className="text-xs text-ink-muted">{battingScore.overs} overs</p>
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 border-t border-line pt-4">
              <div className="flex items-center gap-3">
                <TeamBadge
                  shortName={awayVisual.shortName}
                  accentHex={awayVisual.accentHex}
                  size="lg"
                />
                <div>
                  <p className="text-base font-medium text-ink-secondary">{awayVisual.name}</p>
                  <p className="text-xs text-ink-muted">1st Innings</p>
                </div>
              </div>
              <div className="text-right font-mono tabular-nums">
                <p className="text-xl font-semibold text-ink-secondary sm:text-2xl">
                  {firstInningsScore.runs}/{firstInningsScore.wickets}
                </p>
                <p className="text-xs text-ink-muted">{firstInningsScore.overs} overs</p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 border-t border-line pt-5 lg:col-span-3 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6">
            <div>
              <p className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">CRR</p>
              <p className="mt-1 font-mono text-lg font-bold text-ink-primary tabular-nums">
                {battingScore.runRate}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">REQ</p>
              <p className="mt-1 font-mono text-lg font-bold text-accent tabular-nums">
                {battingScore.requiredRunRate}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                Target
              </p>
              <p className="mt-1 font-mono text-lg font-bold text-ink-primary tabular-nums">
                {battingScore.targetRuns}
              </p>
            </div>
            <p className="col-span-3 text-xs leading-relaxed text-ink-muted">{tossSummary}</p>
          </div>

          <div className="flex flex-col gap-2.5 lg:col-span-3 lg:items-end">
            <ButtonLink
              href="/match/demo"
              variant="primary"
              size="lg"
              className="w-full lg:w-auto"
              rightIcon={<ArrowUpRight className="h-4 w-4" aria-hidden="true" />}
            >
              View Match
            </ButtonLink>
            <p className="text-[11px] text-ink-muted">
              Sample scorecard · no live backend connected yet
            </p>
          </div>
        </div>
      </Card>
    </section>
  );
}
