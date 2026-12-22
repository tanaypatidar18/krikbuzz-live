import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  readonly tone?: 'default' | 'elevated' | 'accent' | undefined;
}

const TONE_CLASSES: Readonly<Record<NonNullable<CardProps['tone']>, string>> = {
  default: 'bg-surface border-line shadow-[var(--shadow-card)]',
  elevated: 'bg-elevated border-line-strong shadow-[var(--shadow-elevated)]',
  accent: 'bg-surface border-accent-border shadow-[var(--shadow-card)]',
};

export function Card({ tone = 'default', className, ...props }: CardProps) {
  return (
    <div
      className={cn('rounded-xl border text-ink-primary', TONE_CLASSES[tone], className)}
      {...props}
    />
  );
}

export interface CardHeaderProps extends HTMLAttributes<HTMLDivElement> {
  readonly title: string;
  readonly description?: string | undefined;
  readonly action?: ReactNode;
}

export function CardHeader({ title, description, action, className, ...props }: CardHeaderProps) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4',
        className,
      )}
      {...props}
    >
      <div className="min-w-0">
        <h2 className="text-sm font-semibold tracking-tight text-ink-primary sm:text-base">
          {title}
        </h2>
        {description ? (
          <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">{description}</p>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

export function CardContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('p-5', className)} {...props} />;
}
