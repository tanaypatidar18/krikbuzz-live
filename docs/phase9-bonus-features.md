# Phase 9 — Bonus Features: Push Notifications, PWA Offline Scorecard & Voice Ask the Match

This document describes the architecture, configuration, security model, testing approach, and known limitations for the three Phase 9 bonus features in **Krikbuzz Live**.

## 1. Wicket Push Notifications (Web Push + VAPID)

### Database Model

- Prisma model: `PushSubscription` (`@@map("push_subscriptions")`), migration `20261223040000_phase9_push_subscriptions`.
- Fields: `id`, `userId` (FK → `users.id`, `ON DELETE CASCADE`), `matchId` (nullable FK), `endpoint` (`@unique`), `p256dh`, `auth`, `enabled`, `createdAt`, `updatedAt`.
- Indexes: `endpoint` (unique), `(userId, enabled)`, `(matchId, enabled)`.
- Default-deny Supabase RLS enabled (accessed exclusively by the Express API server role).

### API Endpoints (all authenticated — `401` if unauthenticated)

| Method & Path                | Purpose                                                                                                                                   | Responses                         |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `GET /api/push/status`       | Returns whether VAPID is configured, the **public** VAPID key only, and the authenticated user's active subscription count & match IDs.   | `200`, `401`                      |
| `POST /api/push/subscribe`   | Registers or updates a device subscription for the authenticated user (strict Zod validation, requires `https://` or `http://localhost`). | `201`, `401`, `403`, `404`, `422` |
| `DELETE /api/push/subscribe` | Removes a subscription owned by the authenticated user.                                                                                   | `200`, `401`, `403`, `404`, `422` |

### Security & Ownership

- `VAPID_PRIVATE_KEY` is strictly server-side and never returned in API responses or bundled into Next.js client code.
- Users are derived solely from the verified JWT (`req.user.id`); client-supplied user IDs are rejected by `.strict()` schemas.
- Cross-user endpoint hijacking or deletion returns `403 Forbidden`.

### Asynchronous Wicket Delivery

- Hooked non-blockingly into `onDeliveryCommitted` inside `apps/api/src/app.ts`.
- Triggers only on genuine wicket dismissals (`ball.isWicket && ball.wicketType !== 'retired_hurt'`).
- Payload contains verified match data only (`title`, `body`, `matchId`, `url`, `seq`, `timestamp`).
- Deduplicates durably across all API instances using PostgreSQL table `push_notification_jobs` (`UNIQUE(match_id, seq, notification_type)`, migration `20261223050000_phase9_push_notification_jobs`) paired with service worker notification `tag: wicket-${matchId}-${seq}`.
- Atomically claims jobs with `FOR UPDATE SKIP LOCKED`, tracks `pending` / `processing` / `sent` / `failed` states, fences completion updates by `worker_id`, and recovers crashed worker leases after `lease_expires_at` (bounded by `max_attempts`).
- Tracks `delivered_subscription_ids` so retries after partial provider failures skip already-accepted devices, and marks jobs `sent` only after all active targets succeed or expired (`404` / `410`) subscriptions are cleaned up.
- Failures never block ball persistence, simulator ticks, or WebSocket broadcasts.

### Environment Variables (API only)

Generate a VAPID key pair using `pnpm --filter @krikbuzz/api exec web-push generate-vapid-keys`:

```env
VAPID_PUBLIC_KEY=<your-base64url-public-key>
VAPID_PRIVATE_KEY=<your-base64url-private-key>
VAPID_SUBJECT=mailto:alerts@example.com
```

## 2. Progressive Web App (PWA) & Offline Scorecard

### Manifest & Shell

- Manifest: `apps/web/public/manifest.json` (`display: standalone`, Stadium Dark `#0b1120` theme/background, `/icon.svg` maskable icon).
- Viewport metadata & manifest linked in `apps/web/app/layout.tsx`.
- Registration component: `PwaServiceWorkerRegister` in `apps/web/components/pwa/pwa-controls.tsx`.
- Install prompt: `InstallAppButton` listens to `beforeinstallprompt` and `appinstalled` without nagging, hiding cleanly on unsupported browsers (e.g., iOS Safari where users install via Share → Add to Home Screen).

### Service Worker Security (`apps/web/public/sw.js`)

- Versioned shell cache (`krikbuzz-shell-v1`); deletes obsolete caches during `activate`.
- **Never caches:**
  - Non-`GET` requests (`POST`, `PUT`, `PATCH`, `DELETE`).
  - Any request carrying an `Authorization` header.
  - Cross-origin requests.
  - Sensitive prefixes/paths: `/api/auth/`, `/api/users/`, `/api/admin/`, `/api/push/`, `/chat`, `/predictions/me`, `/ask`.
- Uses network-first for HTML navigation requests and caches only safe static assets (`/_next/static/`, `/icon.svg`, `/manifest.json`).
- Handles `push` and `notificationclick` events, validating that target URLs start with `/`.

### Offline Scorecard Snapshot (`apps/web/lib/offline/scorecard-cache.ts`)

- Stores only the latest public `ApiMatchScoreboard` JSON under `krikbuzz:scorecard:v1:<matchId>` with `{ version, matchId, syncedAt, scoreboard }`.
- Validates schema version and `matchId` on load; discards corrupt or mismatched entries.
- Wired into `apps/web/hooks/use-match-stream.ts`:
  - Updates cache whenever live scoreboard refreshes or ball updates arrive.
  - On API failure or browser `offline` event, serves the cached snapshot with `isOfflineCached: true` and `hasLiveData: false` so stale data is **never** presented as live.
  - Displays an explicit `offline (cached)` badge and `Last synced: <time>` banner in `MatchCentreView`.
  - Automatically reconnects and replaces stale snapshots when browser `online` fires.
  - Falls back to the honest `Offline Preview Fixture` notice when no cached snapshot exists.

## 3. Voice Ask the Match (Web Speech API)

### Helper Module (`apps/web/lib/voice/speech.ts`)

- Capability detection for `SpeechRecognition` / `webkitSpeechRecognition` and `speechSynthesis` / `SpeechSynthesisUtterance`.
- Text sanitization (strips control characters, collapses whitespace, caps length at 280 chars for input).
- Actionable error mapping for `not-allowed`, `service-not-allowed`, `no-speech`, `audio-capture`, `network`, and `aborted`.

### UI Behavior (`apps/web/components/ask/ask-match-view.tsx`)

- **Voice Input (STT):** Explicit user-click Start/Stop button (`Mic` / `MicOff`), live listening indicator, places recognized transcript into the editable input box so the user can inspect/edit before submitting to the existing verified `POST /api/matches/demo/ask` endpoint.
- **Voice Output (TTS):** Per-message `Speak` / `Stop` button on assistant replies plus a header `Read Replies: On/Off` toggle (default `Off`). Always calls `speechSynthesis.cancel()` before new speech to avoid overlap and cancels on unmount.
- **Browser Compatibility:**
  - Chrome / Edge / Android Chrome: Full STT + TTS support.
  - Safari: Partial / webkit-prefixed STT; TTS supported.
  - Firefox / headless browsers without Web Speech API: Mic button gracefully disables with explanatory tooltip & helper note; text input remains fully functional.

## 4. Testing Summary

- **Backend push tests (`apps/api/tests/push.integration.test.ts`):** Uses mocked `PushSender` and in-memory repositories to verify `401`, `403` ownership protection, `404`, `422` HTTPS enforcement, idempotent upsert, status privacy, wicket payload integrity, `retired_hurt` exclusion, `(matchId, seq)` deduplication, `410` expired cleanup, bounded retries, and non-blocking simulator persistence.
- **Frontend PWA/cache/voice tests (`apps/web/tests/phase9-pwa-voice.test.ts`):** Validates `manifest.json`, `sw.js` security guards, versioned `scorecard-cache.ts` (including no-sensitive-fields check), and `lib/voice/speech.ts` helpers.
- **E2E tests (`apps/web/tests/e2e/`):** Verifies pages render cleanly including the updated Ask voice control.

## 5. Known Limitations & Deferred Live Verification

1. **Real browser/device push delivery:** `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` are not yet set in `.env`. Automated tests use a mocked `PushSender` — real OS push delivery requires setting VAPID keys and testing on HTTPS or `localhost` in a push-capable browser.
2. **Real microphone STT / speaker TTS QA:** Headless CI/Playwright environments lack physical microphones; manual verification in Chrome/Edge is required to confirm live audio transcription quality.
3. **Isolated live PostgreSQL worker test:** `PrismaPushJobRepository` raw SQL (`FOR UPDATE SKIP LOCKED` + lease recovery) is deployed to Supabase with RLS enabled; multi-instance concurrency tests in `push.integration.test.ts` use an isolated in-memory mirror matching the same constraints because `TEST_DATABASE_URL` is not configured.
4. **Live Gemini verification & isolated `TEST_DATABASE_URL`:** Remain deferred from earlier phases (placeholder `GEMINI_API_KEY`; no separate test Postgres database configured).
