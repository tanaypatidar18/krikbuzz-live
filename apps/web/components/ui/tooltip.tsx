import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface TooltipProps {
  readonly content: string;
  readonly children: ReactNode;
  readonly className?: string | undefined;
}

export function Tooltip({ content, children, className }: TooltipProps) {
  const id = useId();

  return (
    <span className={cn('group relative inline-flex items-center', className)}>
      <span aria-describedby={id} className="inline-flex">
        {children}
      </span>
      <span
        id={id}
        role="tooltip"
        className={cn(
          'pointer-events-none absolute bottom-full left-1/2 z-30 mb-2 -translate-x-1/2 whitespace-nowrap',
          'rounded-md border border-line-strong bg-elevated px-2.5 py-1 text-[11px] font-medium text-ink-primary shadow-lg',
          'opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100',
        )}
      >
        {content}
      </span>
    </span>
  );
}
