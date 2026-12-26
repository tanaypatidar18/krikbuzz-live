import type { SimulatorService } from './simulator.service.js';

export interface SchedulerStartOptions {
  readonly loopOnComplete?: boolean;
}

interface ActiveTimer {
  timer: NodeJS.Timeout | null;
  stopped: boolean;
  inFlight: boolean;
  nextDueAt: number;
  skippedTicks: number;
}

/**
 * Deadline-based non-overlapping scheduler coordinated with PostgreSQL locking.
 *
 * Uses monotonic-style target deadlines (`nextDueAt += intervalMs`) so a normal
 * commit latency (e.g. 250ms–600ms) never drifts the cadence above `intervalMs`.
 * If a tick genuinely overruns `intervalMs`, `skippedTicks` is incremented and
 * `nextDueAt` resets cleanly to avoid burst catch-up deliveries.
 *
 * When `loopOnComplete` is enabled (used for the always-live `demo` match), the scheduler
 * automatically resets the completed match (incrementing `currentCycle`) and keeps running.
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
      timer: null,
      stopped: false,
      inFlight: false,
      nextDueAt: Date.now() + intervalMs,
      skippedTicks: 0,
    };

    const scheduleNext = () => {
      if (entry.stopped) return;
      const now = Date.now();
      let delayMs = entry.nextDueAt - now;
      if (delayMs < -intervalMs) {
        entry.skippedTicks += Math.floor(-delayMs / intervalMs);
        entry.nextDueAt = now + intervalMs;
        delayMs = intervalMs;
      } else if (delayMs < 0) {
        delayMs = 0;
      }
      entry.timer = setTimeout(() => {
        entry.timer = null;
        void runTick();
      }, delayMs);
      entry.timer.unref?.();
    };

    const runTick = async () => {
      if (entry.stopped || entry.inFlight) return;
      entry.inFlight = true;
      try {
        const result =
          typeof this.service.stepScheduledTick === 'function'
            ? await this.service.stepScheduledTick(matchId)
            : await this.service.stepMatch(matchId, { count: 1 });

        if (result.transition === 'match_completed') {
          if (loopOnComplete) {
            await this.service.resetMatch(matchId, true);
          } else {
            this.stop(matchId);
            return;
          }
        }
      } catch (error: unknown) {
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
          } else {
            this.stop(matchId);
            return;
          }
        } else {
          console.warn(`[simulator-scheduler] Tick skipped for ${matchId}: ${msg}`);
        }
      } finally {
        entry.inFlight = false;
        entry.nextDueAt += intervalMs;
        scheduleNext();
      }
    };

    this.timers.set(matchId, entry);
    scheduleNext();
    return true;
  }

  getSkippedTicks(matchId: string): number {
    return this.timers.get(matchId)?.skippedTicks ?? 0;
  }

  stop(matchId: string): boolean {
    const entry = this.timers.get(matchId);
    if (!entry) return false;
    entry.stopped = true;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    this.timers.delete(matchId);
    return true;
  }

  isRunning(matchId: string): boolean {
    return this.timers.has(matchId);
  }

  stopAll(): void {
    for (const entry of this.timers.values()) {
      entry.stopped = true;
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
    }
    this.timers.clear();
  }
}
