import { Radio, RefreshCw, WifiOff } from 'lucide-react';
import type { StreamConnectionState } from '@/data/mock/types';
import { cn } from '@/lib/cn';
import { StatusBadge, type BadgeTone } from '@/components/ui';

export const CONNECTION_META: Readonly<
  Record<
    StreamConnectionState,
    { readonly label: string; readonly tone: BadgeTone; readonly description: string }
  >
> = {
  connected: {
    label: 'Connected',
    tone: 'live',
    description: 'Subscribed to the live WebSocket feed. Receiving persisted deliveries in order.',
  },
  connecting: {
    label: 'Connecting',
    tone: 'info',
    description: 'Establishing live match feed connection to the backend API.',
  },
  reconnecting: {
    label: 'Reconnecting',
    tone: 'warning',
    description: 'Connection interrupted. Retrying with exponential backoff and replay recovery.',
  },
  recovering: {
    label: 'Recovering',
    tone: 'warning',
    description: 'Reconciling missed deliveries from PostgreSQL via HTTP sequence replay.',
  },
  disconnected: {
    label: 'Disconnected',
    tone: 'danger',
    description: 'Live stream disconnected. Start the backend server or retry to reconnect.',
  },
};

export function ConnectionStatusBadge({ state }: { readonly state: StreamConnectionState }) {
  const meta = CONNECTION_META[state];
  const icon =
    state === 'connected' ? (
      <Radio className="h-3.5 w-3.5" aria-hidden="true" />
    ) : state === 'disconnected' ? (
      <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
    ) : (
      <RefreshCw
        className={cn(
          'h-3.5 w-3.5',
          (state === 'reconnecting' || state === 'recovering') && 'animate-spin',
        )}
        aria-hidden="true"
      />
    );

  return (
    <StatusBadge tone={meta.tone} dot={state === 'connected'} pulse={state === 'connected'}>
      <span className="inline-flex items-center gap-1">
        {icon}
        {meta.label}
      </span>
    </StatusBadge>
  );
}
