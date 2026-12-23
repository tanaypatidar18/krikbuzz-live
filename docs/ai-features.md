# Gemini AI Integration: Commentary, Ask the Match & Innings Summary (Phase 8)

This document describes Krikbuzz Live's three server-side Gemini AI features, built on PostgreSQL-verified match data and the existing Redis Pub/Sub + WebSocket architecture.

## 1. Shared Gemini Configuration

- Single reusable client: [gemini.client.ts](file:///c:/Users/tanay/OneDrive/Desktop/Krikbuzz%20Live/apps/api/src/ai/gemini.client.ts) (`GeminiClient`).
- Environment variables (server-only, never `NEXT_PUBLIC_*`):
  - `GEMINI_API_KEY`
  - `GEMINI_MODEL` (default `gemini-2.5-flash`)
- Features native `fetch`, per-request timeout (`8s`), bounded retries (`maxRetries`), strict Zod output validation, and zero secret exposure.

## 2. Feature A — Asynchronous AI Ball-by-Ball Commentary

- Durable job queue: reuses existing `commentaries` table (`ballId @unique`, `status`, `attempts`, `nextAttemptAt`, `lastError`).
- Migration: `prisma/migrations/20261223030000_phase8_ai_summaries/migration.sql`.
- **Non-blocking:** Simulator commits `Ball` + `OutboxEvent` and broadcasts live score independently. `CommentaryWorker` runs asynchronously in a persistent Node.js process (never inside Vercel serverless functions).
- **Idempotency & retry:** `enqueueJobForBall` uses `skipDuplicates: true`; `markReady` uses guarded `UPDATE ... WHERE id = $1 AND status = 'pending'`. Transient errors retry with exponential backoff up to `5` attempts before marking `failed`.
- **WebSocket event:** `{ type: "commentary", matchId, seq, commentaryId, text, createdAt }`.
- **API:** `GET /api/matches/:id/commentary`.
- When `GEMINI_API_KEY` is unconfigured/placeholder, jobs remain honestly pending (no fabricated AI copy).

## 3. Feature B — Ask the Match (`POST /api/matches/:id/ask`)

- Exact contract: `{ "question": "..." }` → `{ "answer": "..." }` (rate-limited `20/min`, strict Zod `422`).
- **Verified-facts-only pipeline (zero model-generated SQL):**
  1. Validate & classify intent (`score`, `batters`, `bowlers`, `run_rate`, `wickets`, `chase`, `last_over`, `summary`, `out_of_scope`).
  2. Query approved backend functions only (`SimulatorRepository`) and compute numeric stats deterministically.
  3. Pass verified JSON facts + sanitized `<user_question>` to Gemini explaining only supplied facts.
  4. On Gemini outage/timeout or unconfigured key, fall back cleanly to the deterministic verified-facts answer (never fabricates statistics).
  5. Out-of-scope or secret-seeking prompts receive a polite scope-limited refusal.

## 4. Feature C — AI Innings Summary (Strictly 3 Highlights)

- Model: `innings_summaries` (`UNIQUE(match_id, innings_number)`, default-deny RLS enabled).
- **Trigger:** Generated automatically and idempotently once an innings reaches `status === 'completed'`. Never generates before completion.
- **Strictly 3 highlights:** Enforced via `z.tuple([summaryHighlightSchema, summaryHighlightSchema, summaryHighlightSchema])`. Every highlight keeps backend-verified `seq` and `player` attribution. When Gemini is unavailable, verified deterministic highlights are persisted.
- **API:** `GET /api/matches/:id/summary` (public cached retrieval) and `POST /api/matches/:id/summary/generate` (admin-only explicit regeneration).

## 5. Verification Commands

```bash
pnpm --filter @krikbuzz/api exec vitest run tests/ai.unit.test.ts tests/ai.integration.test.ts
pnpm test
pnpm lint
pnpm typecheck
pnpm build
pnpm test:e2e
```

> **Live Gemini notice:** Until a real `GEMINI_API_KEY` is configured in `.env`, all AI unit/integration tests run deterministically with mocked Gemini responses, and both Phase 7 live moderation smoke testing and live Gemini commentary/Ask/summary calls are explicitly marked `NOT RUN`.
