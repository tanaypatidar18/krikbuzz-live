import { describe, expect, it } from 'vitest';
import { getEnv } from '../src/config/env.js';
import { SimulatorScheduler } from '../src/simulator/simulator.scheduler.js';
import type { FastCommitDeliveryParams } from '../src/simulator/simulator.repository.js';
import { SimulatorService } from '../src/simulator/simulator.service.js';
import {
  InMemorySimulatorLock,
  InMemorySimulatorRepository,
} from './helpers/in-memory-simulator.js';

describe('Mandatory Requirement E — Always-Live DEMO Simulator', () => {
  it('defaults SIMULATOR_DEFAULT_INTERVAL_MS to 2000ms (<= 3000ms Accijob requirement)', () => {
    const env = getEnv({ NODE_ENV: 'test' });
    expect(env.SIMULATOR_DEFAULT_INTERVAL_MS).toBeLessThanOrEqual(3000);
    expect(env.SIMULATOR_DEFAULT_INTERVAL_MS).toBe(2000);
  });

  it('stepScheduledTick commits via fast atomic path and recovers cleanly from stale cache', async () => {
    const repo = new InMemorySimulatorRepository();
    const lock = new InMemorySimulatorLock();
    const demo = await repo.createMatch({
      slug: 'demo',
      mode: 'demo',
      oversPerInnings: 2,
      maxWickets: 10,
    });

    let fastCalls = 0;
    let forcedStaleOnce = false;
    const origRepo = repo;
    const wrappedRepo = Object.assign(Object.create(Object.getPrototypeOf(repo)), repo, {
      async commitDeliveryFastAtomic(params: FastCommitDeliveryParams) {
        fastCalls += 1;
        if (!forcedStaleOnce && params.seq === 2) {
          forcedStaleOnce = true;
          return { status: 'stale' as const, actualLastSeq: 2 };
        }
        const saved = await origRepo.recordNextDeliveryAtomic({ matchId: params.matchId });
        if (!saved.newBall) {
          return { status: 'completed' as const };
        }
        return { status: 'committed' as const, ball: saved.newBall };
      },
    });

    const committed: number[] = [];
    const svc = new SimulatorService(wrappedRepo, lock, undefined, (balls) => {
      for (const b of balls) committed.push(b.seq);
    });

    const r1 = await svc.stepScheduledTick(demo.id);
    expect(r1.deliveries[0]?.seq).toBe(1);
    const r2 = await svc.stepScheduledTick(demo.id);
    expect(r2.deliveries[0]?.seq).toBe(2);
    expect(forcedStaleOnce).toBe(true);
    expect(fastCalls).toBe(3); // 1st ball + stale retry + recovered 2nd ball
    expect(committed).toEqual([1, 2]);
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
