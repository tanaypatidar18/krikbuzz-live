import type { ReactNode } from 'react';
import type { BallEvent } from '@krikbuzz/shared';
import { cn } from '@/lib/cn';

export type BadgeTone = 'live' | 'neutral' | 'accent' | 'warning' | 'danger' | 'info' | 'demo';

const BADGE_CLASSES: Readonly<Record<BadgeTone, string>> = {
  live: 'bg-accent-soft text-accent border-accent-border',
  accent: 'bg-accent-soft text-accent border-accent-border',
  neutral: 'bg-subtle text-ink-secondary border-line-strong',
  warning: 'bg-extra/12 text-extra border-extra/30',
  danger: 'bg-wicket/12 text-wicket border-wicket/30',
  info: 'bg-boundary-four/12 text-boundary-four border-boundary-four/30',
  demo: 'bg-elevated text-ink-muted border-line-strong',
};

export interface StatusBadgeProps {
  readonly tone?: BadgeTone | undefined;
  readonly dot?: boolean | undefined;
  readonly pulse?: boolean | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

export function StatusBadge({
  tone = 'neutral',
  dot = false,
  pulse = false,
  className,
  children,
}: StatusBadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-semibold tracking-wide uppercase whitespace-nowrap',
        BADGE_CLASSES[tone],
        className,
      )}
    >
      {dot ? (
        <span
          aria-hidden="true"
          className={cn(
            'h-1.5 w-1.5 rounded-full',
            tone === 'live' || tone === 'accent'
              ? 'bg-accent'
              : tone === 'danger'
                ? 'bg-wicket'
                : tone === 'warning'
                  ? 'bg-extra'
                  : tone === 'info'
                    ? 'bg-boundary-four'
                    : 'bg-ink-muted',
            pulse && 'live-dot',
          )}
        />
      ) : null}
      {children}
    </span>
  );
}

export interface TeamBadgeProps {
  readonly shortName: string;
  readonly accentHex: string;
  readonly size?: 'sm' | 'md' | 'lg' | undefined;
}

const TEAM_SIZE_CLASSES = {
  sm: 'h-7 w-7 text-[11px] rounded-md',
  md: 'h-9 w-9 text-xs rounded-lg',
  lg: 'h-11 w-11 text-sm rounded-lg',
} as const;

export function TeamBadge({ shortName, accentHex, size = 'md' }: TeamBadgeProps) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center border border-line-strong bg-elevated font-mono font-bold tracking-wider text-ink-primary',
        TEAM_SIZE_CLASSES[size],
      )}
      style={{
        boxShadow: `inset 0 0 0 1px ${accentHex}33`,
        borderColor: `${accentHex}66`,
      }}
    >
      {shortName}
    </span>
  );
}

export function BallOutcomeBadge({ ball }: { readonly ball: BallEvent }) {
  let label: string;
  let classes: string;
  let ariaLabel: string;

  if (ball.isWicket) {
    label = 'W';
    classes = 'bg-wicket/18 text-wicket border-wicket/45';
    ariaLabel = `Wicket (${ball.wicketType ?? 'out'})`;
  } else if (ball.extraType === 'wide') {
    label = ball.extraRuns > 1 ? `Wd+${ball.extraRuns - 1}` : 'Wd';
    classes = 'bg-extra/15 text-extra border-extra/40';
    ariaLabel = `Wide, ${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'}`;
  } else if (ball.extraType === 'no_ball') {
    label = ball.batsmanRuns > 0 ? `Nb+${ball.batsmanRuns}` : 'Nb';
    classes = 'bg-extra/15 text-extra border-extra/40';
    ariaLabel = `No ball, ${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'}`;
  } else if (ball.batsmanRuns === 6) {
    label = '6';
    classes = 'bg-boundary-six/18 text-boundary-six border-boundary-six/45';
    ariaLabel = 'Six runs';
  } else if (ball.batsmanRuns === 4) {
    label = '4';
    classes = 'bg-boundary-four/18 text-boundary-four border-boundary-four/45';
    ariaLabel = 'Four runs';
  } else if (ball.totalRuns === 0) {
    label = '•';
    classes = 'bg-elevated text-ink-muted border-line-strong';
    ariaLabel = 'Dot ball';
  } else {
    label = String(ball.totalRuns);
    classes = 'bg-subtle text-ink-primary border-line-strong';
    ariaLabel = `${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'}`;
  }

  return (
    <span
      role="img"
      aria-label={`Over ${ball.overNumber}.${ball.ballInOver}: ${ariaLabel}`}
      title={`${ball.overNumber}.${ball.ballInOver} · ${ariaLabel} (${ball.strikerName})`}
      className={cn(
        'inline-flex h-8 min-w-8 items-center justify-center rounded-md border px-1.5 font-mono text-xs font-bold tabular-nums',
        classes,
      )}
    >
      {label}
    </span>
  );
}
