import type { MockOverSummary } from '@/data/mock/types';
import { BallOutcomeBadge, Card, CardContent, CardHeader } from '@/components/ui';

export function RecentDeliveriesPanel({ overs }: { readonly overs: readonly MockOverSummary[] }) {
  return (
    <Card>
      <CardHeader
        title="Recent Deliveries"
        description="Ball-by-ball sequence with extras (Wd/Nb) and wicket (W) markers"
      />
      <CardContent className="space-y-4">
        {overs.map((over) => (
          <div
            key={over.overNumber}
            className="space-y-3 rounded-lg border border-line bg-canvas/50 p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-semibold text-ink-primary">
                  Over {over.overNumber}
                  <span className="ml-2 text-xs font-normal text-ink-muted">{over.bowlerName}</span>
                </p>
              </div>
              <p className="font-mono text-xs text-ink-secondary tabular-nums">
                <span className="font-bold text-ink-primary">
                  {over.runsInOver} run{over.runsInOver === 1 ? '' : 's'}
                </span>
                {over.wicketsInOver > 0 ? (
                  <span className="ml-1.5 text-wicket">
                    · {over.wicketsInOver} wkt{over.wicketsInOver > 1 ? 's' : ''}
                  </span>
                ) : null}
                <span className="ml-2 text-ink-muted">Score {over.scoreAfterOver}</span>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {over.deliveries.map((ball) => (
                <BallOutcomeBadge key={ball.id} ball={ball} />
              ))}
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
