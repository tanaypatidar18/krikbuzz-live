'use client';

import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Trophy } from 'lucide-react';
import { leaderboardUpdateEventSchema, type LeaderboardEntry } from '@krikbuzz/shared';
import { fetchCurrentUser } from '@/lib/api/auth';
import { getWebSocketBaseUrl } from '@/lib/api/matches';
import { fetchLeaderboardApi } from '@/lib/api/predictions';
import { cn } from '@/lib/cn';
import {
  Button,
  ButtonLink,
  Card,
  CardHeader,
  EmptyState,
  LoadingSkeleton,
  StatusBadge,
} from '@/components/ui';

const MATCH_ID = 'demo';

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}`.toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

export function LeaderboardView() {
  const [entries, setEntries] = useState<readonly LeaderboardEntry[]>([]);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const [board, me] = await Promise.all([
        fetchLeaderboardApi(MATCH_ID, signal),
        fetchCurrentUser().catch(() => null),
      ]);
      setEntries(board.entries);
      setCurrentUserId(me?.id ?? null);
      setError(null);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(
        err instanceof Error
          ? `Unable to load leaderboard (${err.message}).`
          : 'Unable to load leaderboard.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);

    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket(
        `${getWebSocketBaseUrl()}?matchId=${encodeURIComponent(MATCH_ID)}&since=0`,
      );
      ws.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        try {
          const parsed = leaderboardUpdateEventSchema.safeParse(JSON.parse(event.data));
          if (parsed.success) {
            setEntries(parsed.data.entries);
            setError(null);
          }
        } catch {
          // Ignore malformed event
        }
      };
    } catch {
      // HTTP remains authoritative
    }

    return () => {
      controller.abort();
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
    };
  }, [load]);

  const podium = entries.slice(0, 3);
  const currentUserEntry = currentUserId
    ? entries.find((entry) => entry.userId === currentUserId)
    : undefined;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
      <div className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-2">
          <p className="font-mono text-[11px] font-semibold tracking-[0.16em] text-accent uppercase">
            Rankings
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-ink-primary sm:text-3xl">
            Live Leaderboard
          </h1>
          <p className="text-sm text-ink-secondary">
            Real-time match standings ranked by points, exact hits, and earliest finish.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {currentUserEntry ? (
            <StatusBadge tone="accent">Your Rank: #{currentUserEntry.rank}</StatusBadge>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => void load()}
          >
            Refresh
          </Button>
        </div>
      </div>

      {error ? (
        <Card className="border-warning/40 bg-warning/10 p-4 text-sm text-ink-primary">
          {error}
        </Card>
      ) : null}

      {loading ? (
        <Card className="space-y-4 p-5">
          <div className="grid gap-4 sm:grid-cols-3">
            {[1, 2, 3].map((slot) => (
              <LoadingSkeleton key={slot} className="h-24 w-full" />
            ))}
          </div>
          <div className="space-y-2.5 pt-2">
            {[1, 2, 3, 4, 5].map((row) => (
              <LoadingSkeleton key={row} className="h-12 w-full" />
            ))}
          </div>
        </Card>
      ) : entries.length === 0 ? (
        <EmptyState
          icon={<Trophy className="h-5 w-5" aria-hidden="true" />}
          title="No rankings yet"
          description="Leaderboard standings appear once the first over completes and player predictions are scored."
          action={
            <ButtonLink href="/predictions" variant="primary" size="sm">
              Go to Predictions
            </ButtonLink>
          }
        />
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-3">
            {podium.map((player) => (
              <Card
                key={player.userId}
                tone={player.rank === 1 ? 'accent' : 'default'}
                className="flex items-center justify-between gap-4 p-5"
              >
                <div className="flex items-center gap-3.5">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-line-strong bg-elevated font-mono text-sm font-bold text-ink-primary">
                    {getInitials(player.displayName)}
                  </span>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-bold text-accent">
                        #{player.rank}
                      </span>
                      <p className="text-sm font-semibold text-ink-primary">{player.displayName}</p>
                    </div>
                    <p className="mt-0.5 text-xs text-ink-muted tabular-nums">
                      {player.correctPredictions}/{player.totalScored} exact ·{' '}
                      {player.accuracyPercent}%
                    </p>
                  </div>
                </div>
                <div className="text-right font-mono tabular-nums">
                  <p className="text-xl font-bold text-ink-primary">
                    {player.totalPoints.toLocaleString()}
                  </p>
                  <p className="text-[10px] uppercase tracking-wider text-ink-muted">pts</p>
                </div>
              </Card>
            ))}
          </div>

          <Card className="overflow-hidden">
            <CardHeader
              title="All Standings"
              description="Authoritative database-backed match rankings (no private account fields exposed)"
              action={<StatusBadge tone="live">{entries.length} Players</StatusBadge>}
            />

            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-line bg-canvas/45 text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                  <tr>
                    <th scope="col" className="px-5 py-3">
                      Rank
                    </th>
                    <th scope="col" className="px-3 py-3">
                      Player
                    </th>
                    <th scope="col" className="px-3 py-3 text-right">
                      Exact / Scored
                    </th>
                    <th scope="col" className="px-3 py-3 text-right">
                      Accuracy
                    </th>
                    <th scope="col" className="px-5 py-3 text-right">
                      Points
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {entries.map((entry) => {
                    const isMe = entry.userId === currentUserId;
                    return (
                      <tr
                        key={entry.userId}
                        className={
                          isMe
                            ? 'bg-accent-soft ring-1 ring-inset ring-accent-border'
                            : 'hover:bg-elevated/40'
                        }
                      >
                        <td className="px-5 py-3.5 font-mono font-bold text-ink-primary tabular-nums">
                          #{entry.rank}
                        </td>
                        <td className="px-3 py-3.5">
                          <div className="flex items-center gap-3">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line-strong bg-elevated font-mono text-[11px] font-bold text-ink-primary">
                              {getInitials(entry.displayName)}
                            </span>
                            <span className="font-medium text-ink-primary">
                              {entry.displayName}
                            </span>
                            {isMe ? <StatusBadge tone="accent">You</StatusBadge> : null}
                          </div>
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono text-ink-secondary tabular-nums">
                          {entry.correctPredictions}/{entry.totalScored}
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono text-ink-secondary tabular-nums">
                          {entry.accuracyPercent}%
                        </td>
                        <td className="px-5 py-3.5 text-right font-mono text-base font-bold text-ink-primary tabular-nums">
                          {entry.totalPoints.toLocaleString()}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <ul className="divide-y divide-line sm:hidden">
              {entries.map((entry) => {
                const isMe = entry.userId === currentUserId;
                return (
                  <li
                    key={entry.userId}
                    className={cn(
                      'flex items-center justify-between gap-3 px-4 py-3.5',
                      isMe && 'bg-accent-soft',
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="w-6 shrink-0 font-mono text-xs font-bold text-ink-muted tabular-nums">
                        #{entry.rank}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-ink-primary">
                          {entry.displayName}
                          {isMe ? ' (You)' : ''}
                        </p>
                        <p className="font-mono text-[11px] text-ink-muted tabular-nums">
                          {entry.correctPredictions}/{entry.totalScored} · {entry.accuracyPercent}%
                        </p>
                      </div>
                    </div>
                    <p className="shrink-0 font-mono text-sm font-bold text-ink-primary tabular-nums">
                      {entry.totalPoints.toLocaleString()}
                    </p>
                  </li>
                );
              })}
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}
