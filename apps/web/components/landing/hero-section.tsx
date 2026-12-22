import { ArrowRight, PlayCircle, Sparkles } from 'lucide-react';
import { DEMO_MATCH_DATA } from '@/data/mock/match';
import { BallOutcomeBadge, ButtonLink, StatusBadge, TeamBadge } from '@/components/ui';

const OVER_RUN_BARS = [
  { over: '11', runs: 7 },
  { over: '12', runs: 10 },
  { over: '13', runs: 8 },
  { over: '14', runs: 14 },
  { over: '15', runs: 12 },
  { over: '16', runs: 9 },
  { over: '17*', runs: 11 },
] as const;

export function HeroSection() {
  const { battingScore, homeVisual, awayVisual, recentOvers } = DEMO_MATCH_DATA;
  const activeOver = recentOvers[0];

  return (
    <section className="stadium-backdrop relative overflow-hidden border-b border-line">
      <div className="mx-auto grid max-w-7xl items-center gap-12 px-4 py-14 sm:px-6 sm:py-20 lg:grid-cols-12 lg:gap-10 lg:px-8 lg:py-24">
        <div className="space-y-6 lg:col-span-6">
          <div className="flex flex-wrap items-center gap-2.5">
            <StatusBadge tone="live" dot pulse>
              Broadcast Match Centre
            </StatusBadge>
            <StatusBadge tone="demo">Demo Preview</StatusBadge>
          </div>

          <h1 className="text-4xl font-bold tracking-tight text-ink-primary sm:text-5xl lg:text-[54px] lg:leading-[1.06]">
            Every ball live. <span className="text-accent">Every moment</span> read by AI.
          </h1>

          <p className="max-w-xl text-base leading-relaxed text-ink-secondary sm:text-lg">
            Follow ball-by-ball cricket with broadcast-grade scoreboards, over predictions,
            real-time fan chat, and grounded match Q&amp;A built for mobile and desktop.
          </p>

          <div className="flex flex-col gap-3 pt-1 sm:flex-row sm:items-center">
            <ButtonLink
              href="/match/demo"
              variant="primary"
              size="lg"
              leftIcon={<PlayCircle className="h-4.5 w-4.5" aria-hidden="true" />}
            >
              Watch Live Match
            </ButtonLink>
            <ButtonLink
              href="#features"
              variant="secondary"
              size="lg"
              rightIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
            >
              Explore Features
            </ButtonLink>
          </div>

          <dl className="grid max-w-md grid-cols-3 gap-4 border-t border-line pt-6">
            <div>
              <dt className="text-xs text-ink-muted">Target latency</dt>
              <dd className="mt-1 font-mono text-lg font-bold text-ink-primary tabular-nums">
                &lt; 250ms
              </dd>
            </div>
            <div>
              <dt className="text-xs text-ink-muted">Over buckets</dt>
              <dd className="mt-1 font-mono text-lg font-bold text-ink-primary tabular-nums">
                3 tiers
              </dd>
            </div>
            <div>
              <dt className="text-xs text-ink-muted">AI layer</dt>
              <dd className="mt-1 font-mono text-lg font-bold text-accent">Gemini</dd>
            </div>
          </dl>
        </div>

        {/* Original geometric broadcast telemetry preview */}
        <div className="lg:col-span-6">
          <div className="overflow-hidden rounded-xl border border-line-strong bg-surface/95 shadow-[var(--shadow-elevated)]">
            <div className="flex items-center justify-between border-b border-line bg-elevated/80 px-4 py-3 sm:px-5">
              <div className="flex items-center gap-2">
                <StatusBadge tone="live" dot pulse>
                  Demo Live
                </StatusBadge>
                <span className="text-xs font-medium text-ink-secondary">
                  {DEMO_MATCH_DATA.match.format} · Harbour Oval
                </span>
              </div>
              <span className="font-mono text-[11px] text-ink-muted">Phase 2 Mock Feed</span>
            </div>

            <div className="space-y-5 p-4 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <TeamBadge
                    shortName={homeVisual.shortName}
                    accentHex={homeVisual.accentHex}
                    size="lg"
                  />
                  <div>
                    <p className="text-sm font-semibold text-ink-primary">{homeVisual.name}</p>
                    <p className="text-xs text-ink-muted">vs {awayVisual.shortName} 188/6 (20.0)</p>
                  </div>
                </div>
                <div className="text-left sm:text-right">
                  <p className="font-mono text-3xl font-bold tracking-tight text-ink-primary tabular-nums sm:text-4xl">
                    {battingScore.runs}/{battingScore.wickets}
                  </p>
                  <p className="font-mono text-xs text-ink-secondary tabular-nums">
                    {battingScore.overs} ov · CRR {battingScore.runRate}
                  </p>
                </div>
              </div>

              <div className="rounded-lg border border-accent-border bg-accent-soft/70 px-3.5 py-2.5 text-xs font-medium text-ink-primary sm:flex sm:items-center sm:justify-between">
                <span>{battingScore.equation}</span>
                <span className="mt-1 block font-mono text-accent tabular-nums sm:mt-0">
                  REQ {battingScore.requiredRunRate}
                </span>
              </div>

              {/* Over-by-over run rate visual */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-[11px] text-ink-muted">
                  <span className="font-mono uppercase tracking-wider">Recent over momentum</span>
                  <span className="font-mono tabular-nums">Runs / Over</span>
                </div>
                <div
                  className="grid grid-cols-7 items-end gap-2 rounded-lg border border-line bg-canvas/70 px-3 pt-4 pb-2.5"
                  aria-label="Recent over run totals bar chart (demo data)"
                >
                  {OVER_RUN_BARS.map((entry) => {
                    const heightPct = Math.max(24, Math.round((entry.runs / 16) * 100));
                    const isCurrent = entry.over.endsWith('*');
                    return (
                      <div key={entry.over} className="flex flex-col items-center gap-1.5">
                        <span className="font-mono text-[10px] text-ink-secondary tabular-nums">
                          {entry.runs}
                        </span>
                        <div className="flex h-16 w-full items-end">
                          <div
                            className={
                              isCurrent
                                ? 'w-full rounded-t bg-accent'
                                : 'w-full rounded-t bg-boundary-four/55'
                            }
                            style={{ height: `${heightPct}%` }}
                          />
                        </div>
                        <span className="font-mono text-[10px] text-ink-muted tabular-nums">
                          {entry.over}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {activeOver ? (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="mr-1 font-mono text-[11px] text-ink-muted uppercase">
                      Ov {activeOver.overNumber}
                    </span>
                    {activeOver.deliveries.map((ball) => (
                      <BallOutcomeBadge key={ball.id} ball={ball} />
                    ))}
                  </div>
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-accent">
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    AI Summary Ready
                  </span>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
