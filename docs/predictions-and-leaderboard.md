# Predictions & Leaderboard Architecture (Phase 6)

This document describes Krikbuzz Live's database-backed over prediction arena, race-safe locking, automatic scoring engine, real-time leaderboard, and WebSocket events.

## 1. Over Indexing Convention

- **User-facing prediction API (`Prediction.over`):** 1-based (`1..oversPerInnings`). Example: Over `1` is the opening over; Over `6` is the sixth over.
- **Database delivery model (`Ball.overNumber`):** 0-based (`0..oversPerInnings - 1`).
- Mapping: **`Ball.overNumber = Prediction.over - 1`**.

## 2. Prediction Lifecycle

1. Match has not started `targetOver` (zero persisted deliveries in `overNumber = targetOver - 1`).
2. Authenticated fan submits `POST /api/matches/:id/predictions`.
3. Backend validates auth, match status, innings, over, and bucket, acquires a PostgreSQL row lock, checks `Ball` existence, and inserts with `status = 'pending'`.
4. After commit, `prediction_update` is broadcast over Redis Pub/Sub -> WebSocket with the aggregate prediction count.
5. Once **any** delivery (including wides/no-balls) of `targetOver` commits, submissions for that over are rejected with `HTTP 409 OVER_LOCKED`.
6. When **6 legal deliveries** complete `targetOver`, `PredictionsService.scorePendingCompletedOvers()` computes actual runs, scores every `pending` prediction **exactly once** inside a PostgreSQL transaction, writes durable `prediction_result` and `leaderboard_update` rows into `outbox_events`, and flushes them via `OutboxPublisher` -> Redis Pub/Sub -> WebSocket.

## 3. Bucket & Scoring Rules

| Prediction Bucket | Actual Over Runs |
| ----------------- | ---------------- |
| `0-5`             | 0 to 5 runs      |
| `6-10`            | 6 to 10 runs     |
| `11+`             | 11 or more runs  |

| Result                | Condition                                 | Points |
| --------------------- | ----------------------------------------- | -----: |
| Exact (`exact`)       | Distance `0` from winning bucket          | **10** |
| Adjacent (`adjacent`) | Distance `1` (`0-5 ↔ 6-10`, `6-10 ↔ 11+`) |  **3** |
| Incorrect (`missed`)  | Distance `2` (`0-5 ↔ 11+`)                |  **0** |

Actual runs sum `ball.totalRuns` across **all** persisted deliveries in that innings and over (bat runs + wides + no-balls + byes + leg-byes). Incomplete overs (fewer than 6 legal balls) are never scored.

## 4. Concurrency-Safe Locking

Both `submitPredictionAtomic` and `recordNextDeliveryAtomic` execute inside a PostgreSQL transaction that begins with:

```sql
SELECT id FROM matches WHERE id = $1::uuid FOR UPDATE;
```

This transaction-scoped row lock serializes prediction submission against first-ball creation across **all** API instances and works cleanly with Supavisor transaction pooling (`:6543`). Combined with `UNIQUE(user_id, match_id, innings, over)` and guarded updates (`WHERE id = $1 AND status = 'pending'`), duplicate submissions and double-scoring are impossible.

## 5. API Contracts

| Endpoint                                   | Auth             | Response                                                                                           |
| ------------------------------------------ | ---------------- | -------------------------------------------------------------------------------------------------- |
| `POST /api/matches/:id/predictions`        | Required (`401`) | `201 { prediction, totalPredictions }` (`409` locked/dup/completed, `422` invalid)                 |
| `GET /api/matches/:id/predictions/me`      | Required (`401`) | `200 { matchId, predictions, stats }`                                                              |
| `GET /api/matches/:id/predictions/results` | Public           | `200 { matchId, matchStatus, currentInnings, currentOver, targetOver, targetOverLocked, results }` |
| `GET /api/matches/:id/leaderboard`         | Public           | `200 { matchId, entries, updatedAt }`                                                              |

## 6. Leaderboard Ranking & Privacy

Each entry exposes only safe public fields: `rank`, `userId`, `displayName`, `totalPoints`, `correctPredictions`, `totalScored`, `accuracyPercent`. Emails, password hashes, roles, and tokens are **never** queried or returned.

Deterministic sort order:

1. Higher `totalPoints`
2. Higher `correctPredictions` (exact hits)
3. Earlier `lastScoreAt` timestamp (earliest achievement)
4. Stable `userId` tie-breaker

`accuracyPercent = (correctPredictions / totalScored) * 100` (returns `0` when `totalScored === 0`).

## 7. WebSocket Events

Delivered on the existing `/ws?matchId=<id>&since=<seq>` room channel (`krikbuzz:match:<matchId>:events`):

- `ball` (Phase 5 contract preserved unchanged)
- `prediction_update`: `{ type, matchId, innings, over, totalPredictions, timestamp }`
- `prediction_result`: `{ type, matchId, innings, over, actualRuns, winningBucket, scoredCount, timestamp }`
- `leaderboard_update`: `{ type, matchId, innings, over, entries, timestamp }`

Scoring events are persisted in `outbox_events` inside the scoring transaction using `seq = innings * 1000 + over` for durability and idempotency.

## 8. Database Migration & Testing

Migration: `prisma/migrations/20261223020000_phase6_predictions/migration.sql` (adds `PredictionStatus`, `status`, `actual_runs`, `points_awarded`, `scored_at`, and index `(match_id, status, innings, over)`).

```bash
pnpm --filter @krikbuzz/api exec vitest run tests/predictions.unit.test.ts tests/predictions.integration.test.ts
pnpm test
pnpm test:e2e
```

Live PostgreSQL concurrency tests (`apps/api/tests/predictions.db.test.ts`) run only when an isolated `TEST_DATABASE_URL` is configured.
