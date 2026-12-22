# Krikbuzz Live — Architecture

## 1. High-Level Topology

Krikbuzz Live uses a **hybrid deployment architecture** that keeps **Vercel** as the primary frontend deployment platform while running stateful real-time and background workloads in a dedicated long-lived Node.js service.

```mermaid
flowchart LR
  Client["Mobile / Desktop Browser (PWA)"]
  Vercel["Vercel: apps/web (Next.js App Router)"]
  API["Stateful Container Host: apps/api (Node.js + Express + WS + Simulator)"]
  PG["Managed PostgreSQL (Neon / PgBouncer)"]
  Redis["Managed Redis (TCP Pub/Sub)"]
  Gemini["Google Gemini API"]

  Client -->|"HTTPS (SSR / Assets)"| Vercel
  Client -->|"HTTPS REST API"| API
  Client <-->|"WSS (Live Match Events)"| API
  API -->|"Pooled TCP (DATABASE_URL)"| PG
  API <-->|"TCP PUBLISH / SUBSCRIBE"| Redis
  API -->|"Server-side HTTPS"| Gemini
```

## 2. Verified Vercel Platform Constraints

Before finalizing this architecture, current official Vercel documentation was checked across five critical dimensions:

### 2.1 Persistent WebSocket Connections

- **Verified capability:** Vercel Functions now natively support WebSockets on all plans when **Fluid Compute** is enabled (default for modern Vercel projects).
- **Verified limitations:**
  - Each WebSocket connection is pinned to a **single function instance** and is **forcibly terminated when that instance reaches its maximum execution duration** (Hobby: `300s` / 5 minutes; Pro & Enterprise: up to `800s`, extended beta up to `1800s` / 30 minutes).
  - Incoming or reconnecting clients are **not guaranteed to land on the same instance**, so in-memory room state and connection maps cannot coordinate multiple users.
  - Mandatory automatic reconnect logic increases complexity and causes periodic reconnect storms during live matches.

### 2.2 Long-Running Background Processes

- **Verified limitations:** Even with Fluid Compute Active CPU billing and `waitUntil`, Vercel Functions remain bounded by `maxDuration` (`300s` Hobby, `800s` Pro/Enterprise standard, `1800s` extended beta). They are **not** designed for permanent daemons or infinite timer loops.

### 2.3 Continuous Cricket Match Simulator Execution

- Running a ball-by-ball match simulator inside a Vercel HTTP route handler is unsafe: a match lasting >5 minutes on Hobby (or >13–30 minutes on Pro) would be terminated mid-innings with `504 FUNCTION_INVOCATION_TIMEOUT`.
- Therefore, the continuous simulator belongs inside the dedicated long-lived `apps/api` process (or a dedicated worker process in a future multi-replica topology).

### 2.4 Redis Connectivity (`PUBLISH` vs `SUBSCRIBE`)

- In pure serverless/Edge runtimes, **Upstash Redis HTTP/REST** (`@upstash/redis`) is ideal for stateless commands (`GET`, `SET`, `PUBLISH`, rate limits, Redis Streams).
- However, classic **Redis Pub/Sub `SUBSCRIBE` / `PSUBSCRIBE` requires a persistent TCP socket** (RESP2/RESP3) and **cannot run over stateless HTTP/REST**.
- Running `apps/api` on a long-lived container host allows a native TCP Redis connection (`REDIS_URL` with `rediss://` in production) for true push-based `SUBSCRIBE` fan-out. Stateless Upstash REST variables are also documented in `.env.example` should Vercel server routes later need lightweight caching or rate limiting.

### 2.5 PostgreSQL Connectivity

- With Fluid Compute or serverless APIs, opening raw unpooled Postgres connections risks exhausting database connection limits.
- **Selected strategy:** Use a **pooled connection string** (`DATABASE_URL`, e.g., Neon `-pooler` / PgBouncer) for runtime Prisma queries and an **unpooled direct URL** (`DIRECT_URL`) for `prisma migrate` schema operations. Both are wired into `prisma/schema.prisma` from Day 1.

## 3. Component Responsibilities

### 3.1 Frontend (`apps/web`)

- Next.js App Router with React 19, TypeScript, and Tailwind CSS.
- Mobile-first UI shell, SSR/streaming entry points, and (in later phases) WebSocket client with reconnection, PWA service worker/offline scorecard, Web Push opt-in, and voice input UX.
- Reads only `NEXT_PUBLIC_*` non-secret variables via `apps/web/lib/env.ts`.
- Never imports database clients, JWT secrets, or Gemini API keys.

### 3.2 Backend (`apps/api`)

- Node.js + TypeScript + Express 5 created over an explicit `node:http` `Server` so Phase 4 can attach `ws` upgrades to the same port without refactoring.
- Centralized Zod environment loader (`src/config/env.ts`).
- Centralized error handler (`src/middleware/error-handler.ts`) producing the shared `ApiErrorResponse` envelope and masking internal errors.
- Clean feature module boundaries reserved under `src/`: `auth/`, `matches/`, `balls/`, `simulator/`, `predictions/`, `leaderboard/`, `chat/`, `ai/`, and `websocket/`.

### 3.3 Shared Contracts (`packages/shared`)

- Single source of truth for Zod validation schemas, TypeScript domain types, API route paths, WebSocket event names, protocol versioning, and Redis channel naming.
- Prevents contract drift between `apps/web`, `apps/api`, and test suites.
- Compiled to `dist/` with `.d.ts` declarations and transpiled by Next.js (`transpilePackages`).

### 3.4 Database (`prisma/` + PostgreSQL)

- System of record for users, matches, innings, ball events, predictions, leaderboard scores, fan chat messages, and push subscriptions.
- Ball events are append-only with monotonic `sequenceNumber` so clients can detect gaps and resync reliably after disconnects.

### 3.5 WebSocket Layer (Planned: Phase 4)

- Attached to `apps/api`'s HTTP server.
- Authenticates optional/required sessions and scopes subscriptions per `matchId`.
- Emits versioned `WsEventEnvelope` messages with event IDs and sequence numbers.
- Client handles exponential backoff reconnection and requests a fresh snapshot on reconnect.

### 3.6 Redis Pub/Sub Layer (Planned: Phase 4)

- Decouples event producers (API mutations, simulator ticks, AI commentary jobs) from WebSocket fan-out instances.
- Uses channel conventions defined in `REDIS_CHANNELS` inside `@krikbuzz/shared`:
  - `krikbuzz:match:{matchId}:events`
  - `krikbuzz:match:{matchId}:chat`
  - `krikbuzz:matches:global`
- Enables horizontal scaling of multiple `apps/api` replicas without losing cross-instance broadcasts.

### 3.7 Simulator Execution Strategy (Planned: Phase 3)

- Runs inside a managed coordinator within `apps/api` (or an isolated worker instance using the exact same domain service) with explicit state persisted in PostgreSQL.
- Supports `start`, `pause`, `step`, and `reset` admin endpoints.
- Interval timers are never left untracked; graceful shutdown stops active loops cleanly on `SIGINT`/`SIGTERM`.
- In multi-instance deployments, a Redis lease/lock prevents two replicas from advancing the same match simultaneously.

### 3.8 Google Gemini Integration Boundary (Planned: Phases 7–8)

- Strictly confined to `apps/api/src/ai/` and server-side chat moderation.
- `GEMINI_API_KEY` never leaves the backend environment.
- Requests are validated, rate-limited, and grounded in persisted match state (balls/innings summary) to minimize hallucinations and avoid blocking the core ball-recording transaction.

## 4. Major Technical Decisions & Rationale

| Decision          | Choice                                                             | Why                                                                                  |
| ----------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| Monorepo          | pnpm workspaces                                                    | Strict dependency isolation, fast installs, zero phantom workspace deps              |
| Contract sharing  | `@krikbuzz/shared` with Zod                                        | Runtime validation + static types from a single source of truth                      |
| Backend framework | Express 5 on `node:http`                                           | Mature ecosystem, first-class Supertest support, trivial `ws` upgrade attachment     |
| Real-time host    | Long-lived container host for `apps/api`                           | Avoids Vercel `maxDuration` WebSocket drops and simulator timeouts                   |
| Frontend host     | Vercel for `apps/web`                                              | Meets deployment requirement with best-in-class Next.js hosting & edge CDN           |
| Redis protocol    | Native TCP `REDIS_URL` for `apps/api`                              | Required for stateful `SUBSCRIBE`; optional REST env retained for serverless         |
| Postgres pooling  | `DATABASE_URL` + `DIRECT_URL`                                      | Prevents connection exhaustion on serverless Postgres while keeping migrations clean |
| TypeScript rigor  | Strict + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes` | Catches null/undefined/shape bugs at compile time                                    |
