import { Radio, RefreshCw, WifiOff } from 'lucide-react';
import type { ConnectionState } from '@/data/mock/types';
import { cn } from '@/lib/cn';
import { StatusBadge, type BadgeTone } from '@/components/ui';

export const CONNECTION_META: Readonly<
  Record<
    ConnectionState,
    { readonly label: string; readonly tone: BadgeTone; readonly description: string }
  >
> = {
  live: {
    label: 'Live',
    tone: 'live',
    description: 'Demo preview of connected real-time stream (Phase 4 attaches WebSocket).',
  },
  connecting: {
    label: 'Connecting',
    tone: 'info',
    description: 'Preview state: establishing initial WebSocket session.',
  },
  reconnecting: {
    label: 'Reconnecting',
    tone: 'warning',
    description: 'Preview state: retrying connection with exponential backoff.',
  },
  offline: {
    label: 'Offline',
    tone: 'danger',
    description: 'Preview state: showing last cached scorecard snapshot.',
  },
};

export function ConnectionStatusBadge({ state }: { readonly state: ConnectionState }) {
  const meta = CONNECTION_META[state];
  const icon =
    state === 'live' ? (
      <Radio className="h-3.5 w-3.5" aria-hidden="true" />
    ) : state === 'offline' ? (
      <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
    ) : (
      <RefreshCw
        className={cn('h-3.5 w-3.5', state === 'reconnecting' && 'animate-spin')}
        aria-hidden="true"
      />
    );

  return (
    <StatusBadge tone={meta.tone} dot={state === 'live'} pulse={state === 'live'}>
      <span className="inline-flex items-center gap-1">
        {icon}
        {meta.label}
      </span>
    </StatusBadge>
  );
}

export interface ConnectionStatePreviewProps {
  readonly value: ConnectionState;
  readonly onChange: (next: ConnectionState) => void;
}

const STATES: readonly ConnectionState[] = ['live', 'connecting', 'reconnecting', 'offline'];

export function ConnectionStatePreview({ value, onChange }: ConnectionStatePreviewProps) {
  return (
    <div
      className="flex flex-wrap items-center gap-1.5"
      role="group"
      aria-label="Preview connection states"
    >
      <span className="mr-1 font-mono text-[10px] font-semibold tracking-wider text-ink-muted uppercase">
        State preview:
      </span>
      {STATES.map((state) => {
        const active = value === state;
        return (
          <button
            key={state}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(state)}
            className={cn(
              'rounded-md border px-2 py-1 text-[11px] font-medium capitalize transition-colors',
              active
                ? 'border-accent-border bg-accent-soft text-accent'
                : 'border-line bg-elevated/60 text-ink-muted hover:border-line-strong hover:text-ink-primary',
            )}
          >
            {state}
          </button>
        );
      })}
    </div>
  );
}
