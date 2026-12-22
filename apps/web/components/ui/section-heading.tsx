import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface SectionHeadingProps {
  readonly eyebrow?: string | undefined;
  readonly title: string;
  readonly description?: string | undefined;
  readonly align?: 'left' | 'center' | undefined;
  readonly action?: ReactNode;
  readonly className?: string | undefined;
}

export function SectionHeading({
  eyebrow,
  title,
  description,
  align = 'left',
  action,
  className,
}: SectionHeadingProps) {
  const isCentered = align === 'center';

  return (
    <div
      className={cn(
        'flex flex-col gap-3',
        !isCentered && action ? 'sm:flex-row sm:items-end sm:justify-between' : '',
        isCentered ? 'items-center text-center' : 'items-start',
        className,
      )}
    >
      <div className={cn('space-y-2', isCentered && 'max-w-2xl')}>
        {eyebrow ? (
          <p className="font-mono text-[11px] font-semibold tracking-[0.16em] text-accent uppercase">
            {eyebrow}
          </p>
        ) : null}
        <h2 className="text-2xl font-bold tracking-tight text-ink-primary sm:text-3xl">{title}</h2>
        {description ? (
          <p className="max-w-2xl text-sm leading-relaxed text-ink-secondary sm:text-base">
            {description}
          </p>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
