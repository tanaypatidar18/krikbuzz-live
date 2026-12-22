# Krikbuzz Live

A mobile-first, real-time live cricket match centre built with Next.js, Node.js, TypeScript, PostgreSQL, Prisma, WebSockets, Redis Pub/Sub, and Google Gemini AI.

## Current Implementation Status

> **Phase 3 — Database & Authentication System (Complete)**  
> Phases 1 (Foundation & Architecture), 2 (Stadium Dark Frontend UI), and 3 (Prisma PostgreSQL schema/migration/seed, JWT + bcryptjs auth, rate limiting, RBAC, `/api/users/me`, frontend Login/Signup integration) are implemented. Match simulator, WebSockets, Redis Pub/Sub, predictions engine, fan chat backend, Gemini AI, push notifications, PWA, and voice features belong to later phases.

See also:

- [docs/database.md](docs/database.md) — Schema, migrations, seed, pooling
- [docs/authentication.md](docs/authentication.md) — JWT, bcrypt, cookies, RBAC, rate limits
- [docs/api.md](docs/api.md) — Health, auth, profile, and admin status endpoints

## Planned Features

- Live scoreboard and ball-by-ball match updates.
- User authentication with JWT, secure password hashing, and role-based access (`fan`, `admin`).
- Continuous cricket match simulator with admin controls (start, pause, step, reset).
- Real-time bidirectional communication via WebSockets scaled with Redis Pub/Sub.
- Over-level run predictions (`0-5`, `6-10`, `11+`) and live leaderboard.
- Fan chat with AI-assisted moderation.
- Google Gemini-powered AI commentary and **Ask the Match** Q&A.
- Web Push notifications for wickets.
- PWA offline scorecard support.
- Voice-powered Ask the Match.

## Technology Stack

| Layer                  | Technology                                               |
| ---------------------- | -------------------------------------------------------- |
| Frontend               | Next.js (App Router), React, TypeScript, Tailwind CSS    |
| Backend                | Node.js, TypeScript, Express 5                           |
| Validation & Contracts | Zod (`@krikbuzz/shared`)                                 |
| Database & ORM         | PostgreSQL, Prisma                                       |
| Real-Time & Scaling    | WebSockets (`ws` in Phase 4), Redis Pub/Sub              |
| AI                     | Google Gemini API (server-side only)                     |
| Testing                | Vitest, Supertest, Playwright                            |
| Tooling                | pnpm workspaces, ESLint (flat config), Prettier          |
| Local Infrastructure   | Docker Compose (PostgreSQL 16 + Redis 7)                 |
| Deployment Target      | Vercel (`apps/web`) + managed stateful host (`apps/api`) |

## Architecture Overview

Verified against current official Vercel documentation (including Fluid Compute):

- **`apps/web` (Vercel):** Serves the Next.js App Router frontend, Tailwind UI, PWA assets, and short-lived server routes.
- **`apps/api` (Long-lived Node.js container host recommended):** Hosts the Express REST API, durable WebSocket hub, continuous cricket simulator loop, persistent TCP Redis `SUBSCRIBE` client, and server-side Gemini integration.
- **PostgreSQL (Neon/Supabase):** Managed relational store with PgBouncer connection pooling (`DATABASE_URL`) and a direct URL (`DIRECT_URL`) for Prisma migrations.
- **Redis (Upstash TCP / Redis Cloud):** Native TCP endpoint (`REDIS_URL`) for real-time `PUBLISH`/`SUBSCRIBE` fan-out across API/WebSocket instances.

See [docs/architecture.md](docs/architecture.md) for full details, constraints, and decision rationale.

## Repository Structure

```text
krikbuzz-live/
├── apps/
│   ├── web/                    # Next.js App Router frontend (Vercel target)
│   │   ├── app/                # Layouts, pages, and /api/health route
│   │   ├── components/         # Reusable UI components (Phase 2+)
│   │   ├── hooks/              # Client hooks (Phase 2+)
│   │   ├── lib/                # Public env loader and client utilities
│   │   ├── public/             # Static & future PWA assets
│   │   └── tests/              # Unit/smoke tests & Playwright E2E root
│   └── api/                    # Node.js + Express backend (stateful host target)
│       ├── src/
│       │   ├── config/         # Centralized Zod-validated env configuration
│       │   ├── middleware/     # Error handler & 404 handler
│       │   ├── auth/           # Authentication boundary (Phase 2+)
│       │   ├── matches/        # Matches boundary (Phase 2+)
│       │   ├── balls/          # Ball events boundary (Phase 2+)
│       │   ├── simulator/      # Match simulator boundary (Phase 3+)
│       │   ├── websocket/      # WebSocket hub boundary (Phase 4+)
│       │   ├── predictions/    # Predictions boundary (Phase 5+)
│       │   ├── leaderboard/    # Leaderboard boundary (Phase 5+)
│       │   ├── chat/           # Fan chat boundary (Phase 6+)
│       │   └── ai/             # Gemini integration boundary (Phase 7+)
│       └── tests/              # Supertest API smoke & integration tests
├── packages/
│   └── shared/                 # @krikbuzz/shared — constants, Zod schemas, TS types
│       └── src/
│           ├── constants/
│           ├── schemas/
│           └── types/
├── prisma/
│   ├── schema.prisma           # PostgreSQL datasource & generator baseline
│   └── migrations/             # Migration history (Phase 2+)
├── tests/
│   ├── contract/               # Cross-service contract tests (Phase 2+)
│   ├── integration/            # End-to-end backend integration tests (Phase 2+)
│   └── load/                   # Load/WebSocket stress tests (Phase 9+)
├── docs/
│   ├── architecture.md
│   └── implementation-roadmap.md
├── .env.example
├── docker-compose.yml
├── eslint.config.mjs
├── package.json
├── pnpm-workspace.yaml
└── tsconfig.base.json
```

## Prerequisites

- **Node.js** `>= 22.0.0` (verified on `v24.18.0`)
- **pnpm** `>= 10.0.0` (can be activated via `corepack enable` or `npm install -g pnpm`)
- **Docker** & **Docker Compose** (for local PostgreSQL and Redis)
- **Git**

## Installation

```bash
pnpm install
```

## Environment Setup

1. Copy the template to a local `.env` file (never commit `.env`):

   ```bash
   cp .env.example .env
   ```

2. Configure **Supabase PostgreSQL (`krikbuzz-live`, `ap-south-1`)** connection strings from **Supabase Dashboard → Connect** (see [docs/database.md](docs/database.md) for pooler vs session/direct details):
   - `DATABASE_URL`: Supavisor **Transaction Pooler** (`port 6543`) with `?pgbouncer=true&connection_limit=1`
   - `DIRECT_URL`: **Direct** or Supavisor **Session Pooler** (`port 5432`) for Prisma migrations
   - `TEST_DATABASE_URL`: Separate isolated empty database for live constraint tests
   - `JWT_SECRET`: Strong random secret (at least 32 characters)

   _(For local Docker instead of Supabase, fill `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, and `REDIS_PASSWORD` to match the localhost URLs.)_

3. Keep `JWT_SECRET`, `GEMINI_API_KEY`, `DATABASE_URL`, `DIRECT_URL`, `TEST_DATABASE_URL`, and `REDIS_URL` strictly server-side. Never prefix secrets with `NEXT_PUBLIC_`.

## Local Development Commands

```bash
# Start PostgreSQL and Redis with health checks
pnpm docker:up

# View service logs / stop services
pnpm docker:logs
pnpm docker:down

# Validate and generate Prisma client
pnpm db:validate
pnpm db:generate

# Run shared package build + API + Web in parallel
pnpm dev

# Or run individually
pnpm dev:web    # http://localhost:3000
pnpm dev:api    # http://localhost:4000
```

## Verification & Testing Commands

```bash
pnpm typecheck     # Build shared contracts & run strict tsc --noEmit across workspaces
pnpm lint          # ESLint strict flat config check
pnpm format:check  # Prettier formatting check
pnpm build         # Build shared, api, and web production bundles
pnpm test          # Run Vitest suites across workspaces
pnpm test:e2e      # Run Playwright E2E tests (mobile & desktop Chromium)
```

### Known Tooling Notes (Phase 1)

- **ESLint 9 deprecation notice:** `eslint@9.39.5` emits a deprecation warning during `pnpm install` because ESLint 10 is available. ESLint 9 is intentionally retained for compatibility with `@next/eslint-plugin-next@15.5.31` and the current plugin stack.
- **Next.js Windows parent lockfile scan (`EPERM`):** Next.js `15.5.31` runs `next/dist/lib/patch-incorrect-lockfile.js`, which walks upward for `package-lock.json` even in a pnpm workspace. If an unrelated `package-lock.json` exists in a parent directory outside the workspace (e.g., user home directory), restricted environments may log an `EPERM` read error without blocking the build. To skip that scan without touching external files, run with `NEXT_IGNORE_INCORRECT_LOCKFILE=1`.
- **Docker Compose:** `docker-compose.yml` uses named volumes, env-var credentials, and service health checks, but runtime container verification requires Docker Desktop to be installed and running.

## Deployment Architecture Overview

- **Frontend (`apps/web`):** Deploy to **Vercel** pointing the root directory at `apps/web` (with monorepo package transpilation enabled for `@krikbuzz/shared`).
- **Backend (`apps/api`):** Deploy to a long-lived container host (e.g., Railway, Fly.io, Render, or Google Cloud Run with `min-instances >= 1`) so persistent WebSockets, the continuous match simulator, and TCP Redis `SUBSCRIBE` operate reliably without hitting serverless duration caps.
- **Database & Cache:** Managed PostgreSQL (Neon with `-pooler` + direct migration URL) and managed Redis supporting native TCP connections.

## Roadmap

All 10 development phases are documented in [docs/implementation-roadmap.md](docs/implementation-roadmap.md).
