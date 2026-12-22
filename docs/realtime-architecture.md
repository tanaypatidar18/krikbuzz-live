# Real-Time WebSocket & Redis Pub/Sub Architecture (Phase 5)

This document defines Krikbuzz Live's fault-tolerant real-time delivery pipeline connecting the cricket simulator, PostgreSQL transactional outbox, Redis Pub/Sub fan-out bus, WebSocket hub, and Next.js live match centre.

## 1. High-Level Sequence

```mermaid
sequenceDiagram
    participant Sim as Simulator Engine
    participant PG as PostgreSQL (Supabase)
    participant Pub as OutboxPublisher
    participant Bus as Redis Pub/Sub
    participant WS_A as WebSocketHub (Instance A)
    participant WS_B as WebSocketHub (Instance B)
    participant Web as Next.js Client

    Sim->>PG: BEGIN TX: INSERT Ball + INSERT OutboxEvent (pending)
    PG-->>Sim: COMMIT
    Sim->>Pub: Trigger immediate flush()
    Pub->>PG: SELECT pending OutboxEvent ORDER BY match_id, seq
    Pub->>Bus: PUBLISH krikbuzz:match:{matchId}:events
    Pub->>PG: UPDATE OutboxEvent SET status='published'
    Bus-->>WS_A: message (Zod validated)
    Bus-->>WS_B: message (Zod validated)
    WS_A-->>Web: WS frame (deduplicated by seq)
    WS_B-->>Web: WS frame (deduplicated by seq)
```

> **Durability boundary:** Redis Pub/Sub is **not** durable storage. PostgreSQL (`balls` + `outbox_events`) is the sole source of truth. Redis distributes already-committed events across API instances.

## 2. Hosting Architecture (Vercel vs Persistent Node.js)

| Component                                                 | Recommended Host                                                      | Reason                                                                                                                           |
| --------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web` (Next.js App Router)                           | **Vercel**                                                            | Optimal edge/SSR hosting for React UI & static assets                                                                            |
| `apps/api` (Express + `ws` + Simulator + OutboxPublisher) | **Persistent Node.js container** (e.g., Railway, Render, Fly.io, ECS) | Serverless functions cannot keep persistent WebSockets, TCP Redis `SUBSCRIBE` connections, or continuous background timers alive |
| PostgreSQL                                                | **Supabase** (Supavisor `:6543` runtime, `:5432` migrations)          | Source of truth for `balls` and `outbox_events`                                                                                  |
| Redis Pub/Sub                                             | Managed Redis TCP (`redis://` or `rediss://`)                         | Cross-instance fan-out between multiple `apps/api` replicas                                                                      |

## 3. WebSocket Endpoint & Security

**Endpoint:** `GET /ws?matchId=<id-or-slug>&since=<seq>`

- Public live feeds are **strictly read-only**. Client messages other than `ping` are ignored/dropped and counted in `droppedMessages`. No simulation or mutation commands are accepted over WebSocket.
- **Query validation (`ws.validation.ts`):** `matchId` matches `^[A-Za-z0-9_-]{1,64}$`; `since` must be a non-negative safe integer (defaults to `0`). Invalid parameters return HTTP `400`; unknown matches return HTTP `404`.
- **Origin allowlist:** Browser connections must match `WEB_ORIGIN` (comma-separated allowlist supported); disallowed origins receive HTTP `403`. Non-browser clients omitting `Origin` are permitted.
- **Limits & backpressure:**
  - `maxPayload`: `16 KiB`
  - `maxConnections`: `1000` (returns `503` when exceeded)
  - Per-IP upgrade rate limit: `120 / min` (returns `429` when exceeded)
  - `bufferedAmount` cap: `1 MiB` (closes slow consumer with `1013` so it reconnects & replays safely)
  - Heartbeat `ping`/`pong`: every `30s`, terminating unresponsive sockets.
- **No JWTs in query strings:** Auth tokens are never transmitted in `/ws` query parameters.

## 4. Required Ball Broadcast Contract

Validated with `ballBroadcastEventSchema` (`packages/shared/src/schemas/index.ts`):

```json
{
  "type": "ball",
  "seq": 1,
  "matchId": "uuid",
  "matchSlug": "demo",
  "innings": 1,
  "over": 0,
  "ball": 1,
  "runs": 4,
  "extras": {},
  "wicket": false,
  "timestamp": "2026-12-23T00:00:00.000Z"
}
```

Optional display metadata (`runsBat`, `isLegal`, `wicketType`, `batter`, `nonStriker`, `dismissedBatter`, `bowler`) accompanies the required fields.

## 5. Transactional Outbox Pattern

Migration: `prisma/migrations/20261223010000_phase5_outbox/migration.sql`

- Table: `public.outbox_events` (default-deny RLS enabled, matching all other public tables).
- Unique constraint: `(match_id, event_type, seq)` prevents duplicate outbox rows.
- Index: `(status, next_attempt_at, seq)` optimizes ordered polling.
- Created **inside the exact same `prisma.$transaction`** as `tx.ball.create(...)`. Uncommitted deliveries can never be broadcast.
- `OutboxPublisher` flushes immediately on commit (for sub-100ms latency) and polls every `250ms` for crash recovery and retries.
- Failed publishes use exponential backoff with jitter (`calculateBackoffDelayMs`) up to `maxAttempts` (`12`), after which rows transition to `failed` for inspection.

## 6. Race-Safe Reconnect & Replay Algorithm

Implemented in `apps/api/src/websocket/ws.client-buffer.ts` and `ws.hub.ts`:

1. Register client session in **`buffering`** mode **before** reading the database.
2. Ensure room subscription on the event bus (`RedisEventBus` / `InMemoryEventBus`) is active so live events during replay are buffered.
3. Read historical committed deliveries `(since, highWater]` from PostgreSQL in ascending `seq` order.
4. Abort cleanly if the client disconnected during the DB query.
5. Emit historical deliveries in strictly ascending `seq` order.
6. Drain buffered live events whose `seq > highWaterSeq`, deduplicating every event by `seq <= lastSentSeq`.
7. Transition client session to **`live`** mode.
8. Bounded replay buffer (`maxReplayBuffer = 500`): closes with `1013` on overflow so the client reconnects cleanly.

## 7. Redis Pub/Sub Channel Strategy & Failure Recovery

- Channel per match: `krikbuzz:match:<matchId>:events` (`REDIS_CHANNELS.matchEvents`).
- Separate `publisher` and `subscriber` `ioredis` TCP clients (subscribers cannot run normal commands).
- Inbound messages are parsed and validated with `ballBroadcastEventSchema.safeParse`; invalid payloads increment `droppedMessages` and are discarded.
- On disconnect, `ioredis` reconnects with exponential backoff + jitter and automatically re-subscribes active channels when `ready`.
- During Redis downtime, deliveries continue persisting normally to PostgreSQL and remain `pending` in `outbox_events` until Redis recovers.
- When `REDIS_URL` is unset or a placeholder (`change_me` / `PLACEHOLDER_LOCAL`), the API falls back cleanly to `InMemoryEventBus` for local development without Redis.

## 8. Frontend Integration & HTTP Reconciliation

- Hook: `apps/web/hooks/use-match-stream.ts`
- API client: `apps/web/lib/api/matches.ts`
- Connection states: `connecting`, `connected`, `reconnecting`, `recovering`, `disconnected`.
- Auto-reconnect uses exponential backoff + jitter (`500ms` base, `15s` cap).
- If an incoming live event skips a sequence (`event.seq > lastSeq + 1`), the hook transitions to `recovering`, calls `GET /api/matches/:id/balls?since=<lastSeq>`, merges missing deliveries strictly in ascending order, and refreshes the authoritative scoreboard.

## 9. Observability

`GET /api/health/realtime` exposes live metrics:

- `activeConnections` & `connectionsPerMatch`
- `eventsPublished` & `eventsReceived`
- `outboxPendingCount`
- `redisStatus` (`disabled`, `connecting`, `ready`, `reconnecting`, `error`)
- `replayCount` & `lastReplayDurationMs`
- `reconnectCount`, `droppedMessages`, `rejectedConnections`
- `latencyMs`: `{ p50, p95, p99, samples }` (measured on live broadcasts only)

## 10. Environment Variables

| Variable                   | Scope     | Purpose                                              |
| -------------------------- | --------- | ---------------------------------------------------- |
| `DATABASE_URL`             | API       | Supabase Supavisor transaction pooler URL (`:6543`)  |
| `DIRECT_URL`               | API / CLI | Supabase session pooler URL (`:5432`) for migrations |
| `REDIS_URL`                | API       | Managed Redis TCP URL (`redis://` or `rediss://`)    |
| `WEB_ORIGIN`               | API       | Allowed CORS & WebSocket `Origin` allowlist          |
| `NEXT_PUBLIC_API_BASE_URL` | Web       | Public HTTP origin of `apps/api`                     |
| `NEXT_PUBLIC_WS_URL`       | Web       | Public WebSocket endpoint (`wss://<host>/ws`)        |

## 11. Verification Commands

```bash
pnpm --filter @krikbuzz/api test
pnpm test
pnpm lint
pnpm format:check
pnpm typecheck
pnpm build
pnpm test:e2e
```
