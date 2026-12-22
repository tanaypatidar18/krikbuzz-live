import { cn } from '@/lib/cn';

export interface BrandLogoProps {
  readonly compact?: boolean | undefined;
  readonly className?: string | undefined;
}

/**
 * Original geometric mark representing cricket stumps intersected by a live signal bar.
 */
export function BrandLogo({ compact = false, className }: BrandLogoProps) {
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-accent-border bg-accent-soft">
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className="text-accent"
        >
          <rect x="6" y="6" width="2.2" height="14" rx="1.1" fill="currentColor" opacity="0.9" />
          <rect x="10.9" y="4" width="2.2" height="16" rx="1.1" fill="currentColor" />
          <rect x="15.8" y="6" width="2.2" height="14" rx="1.1" fill="currentColor" opacity="0.9" />
          <rect x="5" y="4" width="14" height="2" rx="1" fill="#F8FAFC" />
          <circle cx="19" cy="5" r="2.2" fill="#F43F5E" />
        </svg>
      </span>
      {!compact ? (
        <span className="flex items-baseline gap-1 text-base font-bold tracking-tight text-ink-primary">
          <span>Krikbuzz</span>
          <span className="text-accent">Live</span>
        </span>
      ) : null}
    </span>
  );
}
