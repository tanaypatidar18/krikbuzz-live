import { Sparkles } from 'lucide-react';
import type { MockCommentaryEntry } from '@/data/mock/types';
import { Card, CardContent, CardHeader, StatusBadge } from '@/components/ui';

function getToneBadge(tone: MockCommentaryEntry['tone']) {
  switch (tone) {
    case 'wicket':
      return <StatusBadge tone="danger">Wicket</StatusBadge>;
    case 'boundary':
      return <StatusBadge tone="info">Boundary</StatusBadge>;
    case 'analysis':
      return <StatusBadge tone="accent">Insight</StatusBadge>;
    default:
      return <StatusBadge tone="neutral">Update</StatusBadge>;
  }
}

export function CommentaryPanel({ entries }: { readonly entries: readonly MockCommentaryEntry[] }) {
  return (
    <Card className="flex h-full flex-col">
      <CardHeader
        title="AI Commentary"
        description="Sample Gemini commentary layout — Phase 8 connects live model generation"
        action={
          <StatusBadge tone="demo">
            <span className="inline-flex items-center gap-1">
              <Sparkles className="h-3 w-3 text-accent" aria-hidden="true" />
              Demo Copy
            </span>
          </StatusBadge>
        }
      />
      <CardContent className="space-y-3.5">
        {entries.map((entry) => (
          <article
            key={entry.id}
            className="space-y-2 rounded-lg border border-line bg-canvas/55 p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="rounded bg-elevated px-2 py-0.5 font-mono text-xs font-bold text-ink-primary tabular-nums">
                  {entry.overBall}
                </span>
                {getToneBadge(entry.tone)}
              </div>
              <span className="text-[11px] text-ink-muted">{entry.generatedAtLabel}</span>
            </div>
            <h3 className="text-sm font-semibold text-ink-primary">{entry.headline}</h3>
            <p className="text-xs leading-relaxed text-ink-secondary">{entry.text}</p>
          </article>
        ))}
      </CardContent>
    </Card>
  );
}
