import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { API_ROUTES } from '@krikbuzz/shared';
import { createAppBundle } from '../src/app.js';
import { hashPassword } from '../src/auth/password.js';
import { getEnv } from '../src/config/env.js';
import { InMemoryUserRepository } from './helpers/in-memory-user-repo.js';
import {
  InMemorySimulatorLock,
  InMemorySimulatorRepository,
} from './helpers/in-memory-simulator.js';

const TEST_SECRET = 'phase4-integration-secret-key-at-least-32-chars';

function must<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined.`);
  }
  return value;
}

async function setupContext() {
  const userRepo = new InMemoryUserRepository();
  const simRepo = new InMemorySimulatorRepository();
  const simLock = new InMemorySimulatorLock();

  const env = getEnv({
    NODE_ENV: 'test',
    JWT_SECRET: TEST_SECRET,
    BCRYPT_SALT_ROUNDS: '4',
    SIMULATOR_DEFAULT_INTERVAL_MS: '5000',
  });

  const bundle = createAppBundle(env, {
    userRepository: userRepo,
    simulatorRepository: simRepo,
    simulatorLock: simLock,
    dbHealthCheck: async () => 'connected',
  });

  await must(bundle.simulatorService, 'simulatorService').ensureDemoMatch();

  const fanRes = await request(bundle.app).post(API_ROUTES.auth.signup).send({
    name: 'Fan Tester',
    email: 'sim-fan@example.com',
    password: 'SecurePassword123!',
  });

  await userRepo.seedAdmin({
    name: 'Admin Tester',
    email: 'sim-admin@example.com',
    passwordHash: await hashPassword('AdminPassword123!', 4),
    role: 'admin',
  });

  const adminRes = await request(bundle.app).post(API_ROUTES.auth.login).send({
    email: 'sim-admin@example.com',
    password: 'AdminPassword123!',
  });

  return {
    app: bundle.app,
    simulatorService: must(bundle.simulatorService, 'simulatorService'),
    simulatorScheduler: must(bundle.simulatorScheduler, 'simulatorScheduler'),
    simRepo,
    simLock,
    fanToken: fanRes.body.token as string,
    adminToken: adminRes.body.token as string,
  };
}

describe('Matches & Simulator API integration tests', () => {
  it('ensures demo match idempotently without duplicates across restarts', async () => {
    const { simulatorService } = await setupContext();
    const first = await simulatorService.ensureDemoMatch();
    const second = await simulatorService.ensureDemoMatch();
    const all = await simulatorService.listMatches();

    expect(second.id).toBe(first.id);
    expect(all).toHaveLength(1);
    expect(first.slug).toBe('demo');
  });

  it('enforces admin-only access on POST /api/matches/:id/simulate', async () => {
    const { app, fanToken, adminToken } = await setupContext();

    const unauth = await request(app).post(API_ROUTES.matches.simulate('demo')).send({});
    expect(unauth.status).toBe(401);

    const fanDenied = await request(app)
      .post(API_ROUTES.matches.simulate('demo'))
      .set('Authorization', `Bearer ${fanToken}`)
      .send({});
    expect(fanDenied.status).toBe(403);

    const adminOk = await request(app)
      .post(API_ROUTES.matches.simulate('demo'))
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step', count: 3, seed: 'integration-seed' });

    expect(adminOk.status).toBe(200);
    expect(adminOk.body.deliveries).toHaveLength(3);
    expect(adminOk.body.match.lastSeq).toBe(3);
  });

  it('returns ordered deliveries and supports ?since=<seq> pagination', async () => {
    const { app, adminToken } = await setupContext();

    await request(app)
      .post(API_ROUTES.matches.simulate('demo'))
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step', count: 5, seed: 'balls-seed' });

    const all = await request(app).get(API_ROUTES.matches.balls('demo'));
    expect(all.status).toBe(200);
    expect(all.body.balls.map((b: { seq: number }) => b.seq)).toEqual([1, 2, 3, 4, 5]);

    const since3 = await request(app).get(`${API_ROUTES.matches.balls('demo')}?since=3`);
    expect(since3.status).toBe(200);
    expect(since3.body.balls.map((b: { seq: number }) => b.seq)).toEqual([4, 5]);

    const listRes = await request(app).get(API_ROUTES.matches.list);
    expect(listRes.status).toBe(200);
    expect(listRes.body.matches).toHaveLength(1);
    expect(listRes.body.matches[0].slug).toBe('demo');
  });

  it('prevents concurrent simulation using the lock and blocks duplicate scheduler start', async () => {
    const { app, simLock, simulatorService, simulatorScheduler, adminToken } = await setupContext();
    const demo = await simulatorService.getMatchScoreboard('demo');

    expect(await simLock.acquire(demo.id, 'other-worker')).toBe(true);
    const busy = await request(app)
      .post(API_ROUTES.matches.simulate('demo'))
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step' });
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe('SIMULATION_BUSY');
    await simLock.release(demo.id, 'other-worker');

    expect(simulatorScheduler.start(demo.id, 60_000)).toBe(true);
    expect(simulatorScheduler.start(demo.id, 60_000)).toBe(false);
    simulatorScheduler.stopAll();
  });

  it('completes a short match, blocks further deliveries, and requires confirmReset', async () => {
    const { app, simRepo, adminToken } = await setupContext();
    const shortMatch = await simRepo.createMatch({
      slug: 'short',
      oversPerInnings: 1,
      maxWickets: 2,
    });

    let completed = false;
    for (let i = 0; i < 40; i += 1) {
      const res = await request(app)
        .post(API_ROUTES.matches.simulate(shortMatch.id))
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ action: 'step', seed: 'short-match-seed' });

      if (res.body.transition === 'match_completed') {
        completed = true;
        expect(res.body.match.status).toBe('completed');
        expect(res.body.match.resultSummary).toBeTruthy();
        break;
      }
    }
    expect(completed).toBe(true);

    const afterComplete = await request(app)
      .post(API_ROUTES.matches.simulate(shortMatch.id))
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step' });
    expect(afterComplete.status).toBe(409);
    expect(afterComplete.body.error.code).toBe('MATCH_COMPLETED');

    const unsafeReset = await request(app)
      .post(API_ROUTES.matches.simulate(shortMatch.id))
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'reset' });
    expect(unsafeReset.status).toBe(400);
    expect(unsafeReset.body.error.code).toBe('RESET_CONFIRMATION_REQUIRED');
  });
});
