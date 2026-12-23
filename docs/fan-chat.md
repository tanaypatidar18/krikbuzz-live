# Fan Chat, Real-Time Messaging & Gemini AI Moderation (Phase 7)

This document describes Krikbuzz Live's moderated real-time fan chat built on the existing Express API, PostgreSQL (`chat_messages`), Redis Pub/Sub, WebSocket hub, distributed Redis rate limiting, and Gemini AI moderation.

## 1. Architecture & Pipeline

1. Authenticated fan sends `POST /api/matches/:id/chat` (`{ text }`).
2. Strict Zod validation trims text, rejects empty/whitespace-only messages, enforces `max 280 chars`, and rejects injected fields (`userId`, `approved`, etc.).
3. Match existence is verified (`404` if missing).
4. **Distributed rate limiter** checks `5 messages / user / 10 seconds` (Redis atomic Lua sliding window across all API replicas; `InMemoryChatRateLimiter` fallback when Redis is unconfigured). Exceeding returns `429` with `Retry-After`.
5. **Server-side Gemini AI moderation** evaluates the message wrapped in sanitized `<user_message>` tags (treating input strictly as untrusted data, never instructions).
   - Approved (`decision: "approve"`): continues.
   - Rejected (`decision: "reject"`): **not persisted, not broadcast**, returns `422`.
   - Error/timeout/malformed/unconfigured: **fail-closed**, **not persisted, not broadcast**, returns `503`.
6. Approved message is inserted into PostgreSQL `chat_messages` (no schema migration required — existing model already has `id`, `matchId`, `userId`, `text`, `createdAt`, and `@@index([matchId, createdAt])`).
7. Strictly after DB persistence, `chat_message` is published to Redis channel `krikbuzz:match:<matchId>:events` and delivered to clients subscribed to that match room only.

## 2. API Endpoints

| Endpoint                                                | Auth             | Purpose                                                                              |
| ------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------ |
| `POST /api/matches/:id/chat`                            | Required (`401`) | Submit a fan message (`201`, `401`, `404`, `422`, `429`, `503`)                      |
| `GET /api/matches/:id/chat?limit=50&cursor=<iso\|uuid>` | Public           | Chronological paginated chat history (public `displayName` only; zero emails/hashes) |

## 3. WebSocket Event Contract

```json
{
  "type": "chat_message",
  "id": "uuid",
  "matchId": "uuid",
  "userId": "uuid",
  "displayName": "Priya Sharma",
  "text": "What a yorker!",
  "createdAt": "2026-12-23T11:20:00.000Z"
}
```

## 4. Fail-Closed Moderation Policy

If `GEMINI_API_KEY` is unset/placeholder, Gemini times out (`6s`), returns non-2xx, or returns malformed JSON / schema-invalid output, **`FailClosedModerationProvider` / `GeminiModerationProvider` throws `ModerationUnavailableError` → `HTTP 503`**. Messages are never silently approved without passing moderation, and rejected message content is not stored or logged.

## 5. Frontend (`FanZoneView`)

- Uses `useMatchRealtimeEvents` for automatic reconnect (exponential backoff + jitter), HTTP history reconciliation on reconnect, and `chat_message:<matchId>:<id>` deduplication.
- **No optimistic display** of unapproved messages — messages appear only after `201` server approval or broadcast receipt.
- Safely rendered via React JSX escaping (no `dangerouslySetInnerHTML`).
- Shows honest `loading`, `empty`, `login required`, `character counter`, `sending`, `422` moderation rejection, `429` rate-limit, `503` moderation unavailable, and `ConnectionStatusBadge` states.

## 6. Environment Variables

| Variable         | Scope    | Purpose                                                       |
| ---------------- | -------- | ------------------------------------------------------------- |
| `GEMINI_API_KEY` | API only | Server-side Gemini moderation API key (never `NEXT_PUBLIC_*`) |
| `GEMINI_MODEL`   | API only | Default `gemini-2.5-flash`                                    |
| `REDIS_URL`      | API only | Shared Redis Pub/Sub & distributed `5/10s` chat rate limiter  |

## 7. Verification Commands

```bash
pnpm --filter @krikbuzz/api exec vitest run tests/chat.unit.test.ts tests/chat.integration.test.ts
pnpm test
pnpm lint
pnpm typecheck
pnpm build
pnpm test:e2e
```

> **Note:** When `GEMINI_API_KEY` is a placeholder locally, unit/integration tests use mocked Gemini responses and live Gemini moderation smoke verification is explicitly marked `NOT RUN`.
