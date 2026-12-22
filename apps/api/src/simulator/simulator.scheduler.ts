import type { SimulatorService } from './simulator.service.js';

interface ActiveTimer {
  readonly timer: NodeJS.Timeout;
  inFlight: boolean;
}

/**
 * In-process interval scheduler coordinated with the DB-backed lease lock.
 * Guarantees non-overlapping ticks per match and clean shutdown on SIGINT/SIGTERM.
 *
 * Deployment note: Continuous schedulers belong in a long-lived container host
 * (e.g., Railway / Fly.io / Render / Cloud Run), NOT serverless Vercel Functions.
 */
export class SimulatorScheduler {
  private readonly timers = new Map<string, ActiveTimer>();

  constructor(private readonly service: SimulatorService) {}

  start(matchId: string, intervalMs: number): boolean {
    if (this.timers.has(matchId)) {
      return false;
    }

    const entry: ActiveTimer = {
      inFlight: false,
      timer: setInterval(() => {
        if (entry.inFlight) return;
        entry.inFlight = true;
        void this.service
          .stepMatch(matchId, { count: 1 })
          .then((result) => {
            if (result.transition === 'match_completed') {
              this.stop(matchId);
            }
          })
          .catch((error: unknown) => {
            const msg = error instanceof Error ? error.message : 'Unknown error';
            if (msg.includes('already ended')) {
              this.stop(matchId);
              return;
            }
            console.warn(`[simulator-scheduler] Tick skipped for ${matchId}: ${msg}`);
          })
          .finally(() => {
            entry.inFlight = false;
          });
      }, intervalMs),
    };

    entry.timer.unref?.();
    this.timers.set(matchId, entry);
    return true;
  }

  stop(matchId: string): boolean {
    const entry = this.timers.get(matchId);
    if (!entry) return false;
    clearInterval(entry.timer);
    this.timers.delete(matchId);
    return true;
  }

  isRunning(matchId: string): boolean {
    return this.timers.has(matchId);
  }

  stopAll(): void {
    for (const entry of this.timers.values()) {
      clearInterval(entry.timer);
    }
    this.timers.clear();
  }
}
