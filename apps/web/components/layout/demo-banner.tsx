import { Info } from 'lucide-react';
import { cn } from '@/lib/cn';

export interface DemoBannerProps {
  readonly message: string;
  readonly className?: string | undefined;
}

export function DemoBanner({ message, className }: DemoBannerProps) {
  return (
    <div
      role="note"
      className={cn(
        'flex items-start gap-2.5 rounded-lg border border-line-strong bg-elevated/80 px-3.5 py-2.5 text-xs leading-relaxed text-ink-secondary',
        className,
      )}
    >
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
      <p>
        <span className="font-semibold text-ink-primary">Demo Data · Phase 2 UI:</span> {message}
      </p>
    </div>
  );
}
