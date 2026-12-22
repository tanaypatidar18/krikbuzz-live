# Krikbuzz Live — Cricket Simulator & Scoring Engine (Phase 4)

## 1. Architecture

```text
apps/api/src/simulator/
├── simulator.config.ts       # Demo match constants, playing XI squads, bowling attacks
├── simulator.types.ts        # Strict TypeScript domain models & reconstructed scoreboard types
├── simulator.validation.ts   # Zod schemas for balls query & simulate endpoint body
├── simulator.engine.ts       # Pure deterministic PRNG generator + centralized scoring reducer
├── simulator.lock.ts         # DB-backed lease lock (Supavisor transaction-pooler safe)
├── simulator.repository.ts   # Prisma transactional persistence & monotonic seq allocation
├── simulator.service.ts      # Orchestrates match lifecycle, locking, stepping, reconstruction
└── simulator.scheduler.ts    # Interval timer coordinator with non-overlapping tick guard

apps/api/src/matches/
└── matches.routes.ts         # GET /api/matches, /:id, /:id/balls, POST /:id/simulate
```

## 2. Database as Single Source of Truth (Score Reconstruction)

Mutable scoreboard counters (`runs`, `wickets`, `legalBalls`, `batterStats`, `bowlerStats`) are **not** stored separately where they could drift out of sync.

Instead, every delivery is persisted atomically inside a Prisma transaction in `balls` with:

- Monotonic unique `(match_id, seq)` constraint
- `extra_type` (`none` | `wide` | `no_ball` | `bye` | `leg_bye`)
- `runs_bat`, `extras`, `total_runs`, `is_legal`, `is_wicket`, `wicket_type`
- `batter`, `non_striker`, `dismissed_batter`, `bowler`

Whenever any API reads or advances a match, `reconstructMatchScoreboard()` replays all persisted `balls` in ascending `seq` order through the single pure reducer `applyDeliveryToInnings()`.

## 3. Cricket Rules Implemented

- **Overs:** Stored strictly as integer `legalBalls`; formatted as `${Math.floor(b / 6)}.${b % 6}` (never float math).
- **Run rate:** `legalBalls === 0 ? 0 : round2((runs * 6) / legalBalls)`.
- **Extras:**
  - `wide`: illegal (`isLegal = false`), **not** faced by batter, bowler conceded `+= extras`, strike swaps on odd `(extras - 1)`.
  - `no_ball`: illegal (`isLegal = false`), **faced** by batter, bowler conceded `+= 1 + runsBat`, only `run_out` wicket allowed, strike swaps on odd `runsBat`.
  - `bye` / `leg_bye`: legal (`isLegal = true`), **faced** by batter, **not** charged to bowler, strike swaps on odd `extras`.
- **Wickets & Dismissals:**
  - `bowled`, `caught`, `lbw`, `stumped`, `hit_wicket`: team wicket `+1` and bowler wicket `+1`.
  - `run_out`: team wicket `+1`, **no** bowler wicket credit, supports dismissing either striker or non-striker.
  - `retired_hurt`: **not** counted as a team or bowler wicket; batter replaced at crease.
- **Over Completion:** Every 6th legal delivery swaps strike, awards a maiden if bowler conceded `0` runs in that over, and rotates the bowler (never bowls consecutive overs).

## 4. Concurrency & Deployment Architecture

- **DB-backed lease lock (`simulator_locks`):** Uses atomic `INSERT ... ON CONFLICT DO UPDATE ... WHERE expires_at <= NOW() OR owner_id = EXCLUDED.owner_id`. Unlike session-level advisory locks, this works safely through **Supabase Supavisor Transaction Pooling (`:6543`)** and multiple API replicas, with automatic TTL expiration for crash recovery.
- **Scheduler:** `SimulatorScheduler` enforces non-overlapping ticks per match and stops cleanly on `SIGINT`/`SIGTERM`.
- **Vercel Deployment Note:** Continuous simulation (`setInterval`) must **not** run inside serverless Vercel Functions (which terminate at `maxDuration`). Run `apps/api` on a long-lived container host (Railway / Fly.io / Render / Cloud Run `min-instances >= 1`).

## 5. API Endpoints

| Method | Path                                 | Auth       | Behavior                                                                                         |
| ------ | ------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------ |
| `GET`  | `/api/matches`                       | Public     | Lists matches with reconstructed live scoreboard summaries                                       |
| `GET`  | `/api/matches/:id`                   | Public     | Full scoreboard (supports `demo` slug or UUID)                                                   |
| `GET`  | `/api/matches/:id/balls?since=<seq>` | Public     | Returns `{ balls: [...] }` ordered ascending where `seq > since`                                 |
| `POST` | `/api/matches/:id/simulate`          | Admin only | `{ action: "step" \| "start" \| "pause" \| "reset", count?, seed?, intervalMs?, confirmReset? }` |

## 6. Match Lifecycle

`scheduled` → `live` → `innings_break` → `live` (2nd innings) → `completed` (or `abandoned`).  
Deliveries are strictly rejected (`409 MATCH_COMPLETED`) once a match ends. Explicit reset requires `{ action: "reset", confirmReset: true }`.

## 7. Verification Commands

```bash
pnpm --filter @krikbuzz/api exec vitest run tests/simulator.engine.test.ts
pnpm --filter @krikbuzz/api exec vitest run tests/simulator.integration.test.ts
pnpm db:migrate:deploy
```

## 8. Environment Variables

- `SIMULATOR_DEFAULT_INTERVAL_MS` (default `5000`) — interval between automated deliveries when an admin sends `{ action: "start" }`.
