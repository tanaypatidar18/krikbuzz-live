import { describe, expect, it } from 'vitest';
import { getEnv } from '../src/config/env.js';
import { SimulatorScheduler } from '../src/simulator/simulator.scheduler.js';
import { SimulatorService } from '../src/simulator/simulator.service.js';
import {
  InMemorySimulatorLock,
  InMemorySimulatorRepository,
} from './helpers/in-memory-simulator.js';

describe('Mandatory Requirement E — Always-Live DEMO Simulator', () => {
  it('defaults SIMULATOR_DEFAULT_INTERVAL_MS to <= 3000ms (at least 1 ball per 3 seconds)', () => {
    const env = getEnv({ NODE_ENV: 'test' });
    expect(env.SIMULATOR_DEFAULT_INTERVAL_MS).toBeLessThanOrEqual(3000);
    expect(env.SIMULATOR_DEFAULT_INTERVAL_MS).toBe(2500);
  });

  it('loops demo simulator indefinitely across match completion (incrementing currentCycle)', async () => {
    const repo = new InMemorySimulatorRepository();
    const lock = new InMemorySimulatorLock();
    const demo = await repo.createMatch({
      slug: 'demo',
      mode: 'demo',
      oversPerInnings: 1,
      maxWickets: 2,
    });
    const service = new SimulatorService(repo, lock);
    const scheduler = new SimulatorScheduler(service);

    let totalDeliveries = 0;
    const svcWithCount = new SimulatorService(repo, lock, undefined, (balls) => {
      totalDeliveries += balls.length;
    });
    const loopScheduler = new SimulatorScheduler(svcWithCount);

    expect(loopScheduler.start(demo.id, 15, { loopOnComplete: true })).toBe(true);

    // Wait long enough for a 1-over / 2-wicket match to complete and loop into cycle >= 1.
    const deadline = Date.now() + 3000;
    let currentCycle = 0;
    while (Date.now() < deadline) {
      const m = await repo.findMatchByIdOrSlug(demo.id);
      currentCycle = m?.currentCycle ?? 0;
      if (currentCycle >= 1 && totalDeliveries > 12) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    loopScheduler.stopAll();
    scheduler.stopAll();

    expect(totalDeliveries).toBeGreaterThanOrEqual(4);
    expect(currentCycle).toBeGreaterThanOrEqual(1);
    const afterBoard = await service.getMatchScoreboard(demo.id);
    expect(afterBoard.id).toBe(demo.id);
  });
});
