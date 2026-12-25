import type { SimulatorService } from './simulator.service.js';

export interface SchedulerStartOptions {
  readonly loopOnComplete?: boolean;
}

interface ActiveTimer {
  readonly timer: NodeJS.Timeout;
  inFlight: boolean;
}

/**
 * In-process interval scheduler coordinated with the DB-backed lease lock.
 * Guarantees non-overlapping ticks per match and clean shutdown on SIGINT/SIGTERM.
 *
 * When `loopOnComplete` is enabled (used for the always-live `demo` match), the scheduler
 * automatically resets the completed match (incrementing `currentCycle`) and keeps running.
 *
 * Deployment note: Continuous schedulers belong in a long-lived container host
 * (e.g., Railway / Fly.io / Render / Cloud Run), NOT serverless Vercel Functions.
 */
export class SimulatorScheduler {
  private readonly timers = new Map<string, ActiveTimer>();

  constructor(private readonly service: SimulatorService) {}

  start(matchId: string, intervalMs: number, options: SchedulerStartOptions = {}): boolean {
    if (this.timers.has(matchId)) {
      return false;
    }

    const loopOnComplete = options.loopOnComplete === true;

    const entry: ActiveTimer = {
      inFlight: false,
      timer: setInterval(() => {
        if (entry.inFlight) return;
        entry.inFlight = true;
        void this.service
          .stepMatch(matchId, { count: 1 })
          .then(async (result) => {
            if (result.transition === 'match_completed') {
              if (loopOnComplete) {
                await this.service.resetMatch(matchId, true);
              } else {
                this.stop(matchId);
              }
            }
          })
          .catch(async (error: unknown) => {
            const msg = error instanceof Error ? error.message : 'Unknown error';
            if (msg.includes('already ended')) {
              if (loopOnComplete) {
                try {
                  await this.service.resetMatch(matchId, true);
                } catch (resetErr) {
                  console.warn(
                    `[simulator-scheduler] Auto-loop reset skipped for ${matchId}: ${resetErr instanceof Error ? resetErr.message : 'Unknown error'}`,
                  );
                }
                return;
              }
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
