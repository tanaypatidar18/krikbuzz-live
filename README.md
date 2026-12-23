# Krikbuzz Live

A mobile-first, real-time live cricket match centre built with Next.js, Node.js, TypeScript, PostgreSQL, Prisma, WebSockets, Redis Pub/Sub, Google Gemini AI, Web Push, PWA offline support, and browser Voice Ask.

## Current Implementation Status

> **Phases 1–9 Implemented · Phase 10 Final QA Complete (Not Deployed)**  
> All core platform features, bonus features, durable multi-instance push deduplication, live PostgreSQL 17 integration tests, and clean fresh-database bootstrap have been implemented and audited locally. **Deployment is intentionally deferred.**

### Feature & Documentation Map

- **Architecture & Roadmap:** [docs/architecture.md](docs/architecture.md) · [docs/implementation-roadmap.md](docs/implementation-roadmap.md)
- **Database & Auth (Phase 3):** [docs/database.md](docs/database.md) · [docs/authentication.md](docs/authentication.md) · [docs/api.md](docs/api.md)
- **Cricket Simulator & Scoring Engine (Phase 4):** [docs/simulator.md](docs/simulator.md)
- **WebSockets, Outbox & Redis Pub/Sub (Phase 5):** [docs/realtime-architecture.md](docs/realtime-architecture.md)
- **Predictions & Leaderboard (Phase 6):** [docs/predictions-and-leaderboard.md](docs/predictions-and-leaderboard.md)
- **Fan Chat & Gemini Moderation (Phase 7):** [docs/fan-chat.md](docs/fan-chat.md)
- **Gemini AI Commentary, Ask & Summaries (Phase 8):** [docs/ai-features.md](docs/ai-features.md)
- **Wicket Push, PWA Offline Scorecard & Voice Ask (Phase 9):** [docs/phase9-bonus-features.md](docs/phase9-bonus-features.md)

## Implemented Features

- **Stadium Dark Frontend (`apps/web`):** Landing page (`/`), Live Match Centre (`/match/demo`), Predictions (`/predictions`), Leaderboard (`/leaderboard`), Fan Zone (`/fan-zone`), Ask the Match (`/ask`), Login (`/login`), and Signup (`/signup`).
- **Database & Auth (`apps/api` + `prisma/`):** PostgreSQL + Prisma (8 migrations, 13 `public` tables with default-deny RLS), JWT + bcryptjs auth, `httpOnly` `SameSite=Lax` cookies, Bearer-token support, `fan`/`admin` RBAC, rate limiting, `GET /api/users/me`, `GET /api/admin/status`.
- **Cricket Simulator & Scoring Engine:** Legal/illegal deliveries, extras (`wide`, `no_ball`, `bye`, `leg_bye`), wickets (including non-dismissal `retired_hurt`), strike rotation, batter/bowler stats, innings & match lifecycle, integer `legalBalls` notation, DB-backed `simulator_locks`, admin `POST /api/matches/:id/simulate`.
- **Real-Time WebSocket & Redis Pub/Sub:** `/ws?matchId=<id>&since=<seq>` hub with origin checks, IP upgrade rate limiting, heartbeats, backpressure protection, race-safe replay, transactional `outbox_events`, deterministic event tie-breaking, and dual-client Redis Pub/Sub with aggregate health reporting.
- **Predictions & Leaderboard:** Over buckets (`0-5`, `6-10`, `11+`), `FOR UPDATE` match-row lock preventing post-start submissions, `UNIQUE(user_id, match_id, innings, over)`, exact (`10`) / adjacent (`3`) / missed (`0`) idempotent scoring, privacy-safe leaderboard with deterministic tie-breaking, auto-reconnecting WS hooks.
- **Fan Chat & Moderation:** `GET/POST /api/matches/:id/chat`, cursor pagination, atomic Redis Lua rate limiter (`5 messages / 10s` per user), fail-closed Gemini moderation (`503` on outage), room-isolated `chat_message` broadcast after commit.
- **Gemini AI Features:** Asynchronous durable `CommentaryWorker` (`commentaries`), verified-facts-only `POST /api/matches/:id/ask` (no model-generated SQL), idempotent `InningsSummaryService` (`innings_summaries`, strictly 3 verified highlights).
- **Bonus Features (Phase 9):**
  - **Wicket Push Notifications:** `GET /api/push/status`, `POST/DELETE /api/push/subscribe`, ownership protection (`403`), durable PostgreSQL `push_notification_jobs` deduplication (`UNIQUE(match_id, seq, notification_type)`, `FOR UPDATE SKIP LOCKED`, lease expiry recovery, `delivered_subscription_ids`, `404`/`410` cleanup).
  - **PWA & Offline Scorecard:** Standalone Stadium Dark `manifest.json`, security-hardened `sw.js` (never caches POST/auth/tokens/chat/private routes), versioned public `scorecard-cache.ts`, honest `offline (cached)` indicator with `Last synced` timestamp, non-nagging install prompt.
  - **Voice Ask the Match:** Browser Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`) with explicit click start/stop, editable transcript review before submitting to `POST /api/matches/demo/ask`, and `SpeechSynthesis` playback with overlap prevention and graceful fallback.

## Technology Stack

| Layer                  | Technology                                               |
| ---------------------- | -------------------------------------------------------- |
| Frontend               | Next.js 15 (App Router), React, TypeScript, Tailwind CSS |
| Backend                | Node.js, TypeScript, Express 5                           |
| Validation & Contracts | Zod (`@krikbuzz/shared`)                                 |
| Database & ORM         | PostgreSQL (Supabase / local), Prisma 6.19               |
| Real-Time & Scaling    | WebSockets (`ws`), Redis Pub/Sub (`ioredis`)             |
| AI                     | Google Gemini API (server-side only)                     |
| Push & PWA             | Web Push (`web-push`, VAPID), Service Worker, Web Speech |
| Testing                | Vitest, Supertest, Playwright                            |
| Tooling                | pnpm workspaces, ESLint 9 (flat config), Prettier        |
| Deployment Target      | Vercel (`apps/web`) + managed stateful host (`apps/api`) |

## Architecture Overview

- **`apps/web` (Vercel target):** Serves the Next.js App Router frontend, Stadium Dark UI, PWA shell/manifest, and `/api/health`.
- **`apps/api` (Long-lived Node.js container host target):** Hosts the Express REST API, `/ws` WebSocket hub, simulator scheduler, outbox publisher, commentary worker, durable push worker, TCP Redis Pub/Sub clients, and server-side Gemini integration.
- **PostgreSQL:** Source of truth with pooled runtime URL (`DATABASE_URL`) and direct migration URL (`DIRECT_URL`).
- **Redis:** Native TCP endpoint (`REDIS_URL`, `rediss://` TLS in managed cloud) for cross-instance Pub/Sub and distributed chat rate limiting.

## Prerequisites

- **Node.js** `>= 22.0.0` (verified on `v24.18.0`)
- **pnpm** `>= 10.0.0`
- **Git**
- Optional: **Docker** & **Docker Compose** (or managed Supabase + Redis)

## Installation & Environment Setup

```bash
pnpm install --frozen-lockfile
cp .env.example .env
```

Key environment variables (never commit `.env`; keep secrets strictly server-side without `NEXT_PUBLIC_`):

- **Database:** `DATABASE_URL`, `DIRECT_URL`, optional `TEST_DATABASE_URL` (separate isolated test DB only)
- **Redis:** `REDIS_URL` (`redis://` local or `rediss://` managed TLS)
- **Auth:** `JWT_SECRET` (32+ chars), `JWT_EXPIRES_IN`, `JWT_ISSUER`, `JWT_AUDIENCE`, `BCRYPT_SALT_ROUNDS`, `AUTH_COOKIE_NAME`
- **AI:** `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-2.5-flash`)
- **Web Push:** `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`
- **Origins / Ports:** `WEB_ORIGIN`, `API_PORT`, `API_BASE_URL`, `NEXT_PUBLIC_API_BASE_URL`, `NEXT_PUBLIC_WS_URL`
- **Simulator:** `SIMULATOR_DEFAULT_INTERVAL_MS`

## Local Development Commands

```bash
pnpm db:validate
pnpm db:generate
pnpm db:migrate:deploy   # Apply committed migrations safely (never use migrate dev on prod)
pnpm dev                 # Start shared build + API (:4000) + Web (:3000)
```

## Verification & Testing Commands

```bash
pnpm install --frozen-lockfile
pnpm db:validate
pnpm typecheck     # Strict tsc --noEmit across shared, api, web
pnpm lint          # ESLint 9 flat config
pnpm format:check  # Prettier formatting check
pnpm build         # Production builds (use NEXT_IGNORE_INCORRECT_LOCKFILE=1 if parent lockfile exists)
pnpm test          # Vitest unit & integration suites across workspaces
pnpm test:e2e      # Playwright E2E tests (mobile & desktop Chromium)
```

## Known Tooling & Environment Limitations

- **External keys required for live smoke tests:** Live Gemini AI checks (`GEMINI_API_KEY`) and real browser Web Push delivery (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`) are deferred until valid credentials are supplied in `.env`.
- **Isolated `TEST_DATABASE_URL`:** Default `pnpm test` skips the 3 live-PostgreSQL test files (`db.constraints.test.ts` live check, `predictions.db.test.ts`, `push.db.test.ts`) unless an isolated `TEST_DATABASE_URL` is provided.
- **No dedicated `/profile` or `/admin` UI pages:** User profile (`GET /api/users/me`) and admin controls (`GET /api/admin/status`, `POST /api/matches/:id/simulate`, `POST /api/matches/:id/summary/generate`) are implemented as authenticated API endpoints.
- **Physical Voice QA:** Automated tests verify Web Speech capability detection, sanitization, and UI controls; live microphone/speaker quality requires manual browser verification.
- **Initial migration checksum note:** The leading UTF-8 BOM in `20261222000000_init/migration.sql` was removed so fresh empty PostgreSQL bootstraps succeed cleanly. Do not run `prisma migrate dev` against the pre-existing production Supabase database; use `prisma migrate deploy`.
- **ESLint 9:** Intentionally retained for compatibility with `@next/eslint-plugin-next@15.5.31`.
- **Next.js Windows parent lockfile scan (`EPERM`):** Pass `NEXT_IGNORE_INCORRECT_LOCKFILE=1` when building if an unrelated `package-lock.json` exists above the workspace.

## Roadmap

All development phases are documented in [docs/implementation-roadmap.md](docs/implementation-roadmap.md).
