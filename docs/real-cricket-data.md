# Real Cricket Data Integration (Provider-Neutral Architecture)

This document details the legitimate external cricket data provider evaluation, official API selection, normalized architecture, strict fake-data removal policy, mode isolation (`real` vs `demo`), and setup instructions for **Krikbuzz Live**.

## 1. Provider Comparison Matrix

| Criterion                          | **Sportmonks Cricket API v2.0** (Recommended)                     | CricketData.org (CricAPI v1)                      | EntitySport Cricket API v2                         | Roanuz Cricket API                       |
| ---------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------- | ---------------------------------------- |
| Base URL                           | `https://cricket.sportmonks.com/api/v2.0/`                        | `https://api.cricapi.com/v1/`                     | `https://rest.entitysport.com/v2/`                 | `https://api.sports.roanuz.com/`         |
| Official Docs                      | https://docs.sportmonks.com/cricket                               | https://cricketdata.org/                          | https://www.doc.entitysport.com/                   | https://www.cricketapi.com/              |
| Live Scores & Fixtures             | Yes (`/livescores`, `/fixtures`)                                  | Yes (`/currentMatches`, `/matches`, `/cricScore`) | Yes (REST + WS)                                    | Yes (REST + WS/Webhook)                  |
| Ball-by-Ball Deliveries (M2/M3/M4) | **Yes — included on all tiers** (`&include=balls`)                | Limited / fantasy tier only                       | Yes (paid)                                         | Yes (paid)                               |
| Full Scorecard (Bat/Bowl/FOW)      | Yes (`&include=runs,batting,bowling`)                             | Yes (`/match_scorecard`)                          | Yes                                                | Yes                                      |
| Playing XI (Captain/WK/Sub)        | Yes (`&include=lineup`)                                           | Squads only (`/squads`)                           | Yes                                                | Yes                                      |
| Prose Commentary                   | Ball outcome labels (Gemini AI provides rich commentary)          | Not guaranteed on free tier                       | Paid add-on ($250–$750/mo)                         | Yes (paid)                               |
| Player Profiles / Stats            | Yes (`/players/{id}`)                                             | Yes (`/players_info`)                             | Yes                                                | Yes                                      |
| Series & Standings                 | Yes (`/leagues`, `/standings/season/{id}`)                        | Series list (`/series`)                           | Yes                                                | Yes                                      |
| IPL & International Coverage       | Major (€29/mo): 20+ leagues; World (€75/mo): 60+ incl. Tests/ODIs | Global (delayed free tier)                        | Starter $150/mo (Intl); Pro $250/mo; Elite $450/mo | Essential ~$192–$213/mo (100 matches/mo) |
| Rate Limit                         | **2,000 calls / hour** (all tiers)                                | 100/day free; 2k–100k/day paid                    | 500k–2M/mo                                         | 800k–1.6M/mo                             |
| Trial Access                       | **14-day free trial** (self-serve)                                | Lifetime free (100/day, delayed)                  | Free sandbox trial                                 | Limited/sales                            |

**Recommendation:** **Sportmonks Cricket API v2.0** provides the strongest alignment with Krikbuzz Live's delivery-level requirements (M2/M3/M4), scorecards, Playing XI, and standings at the lowest transparent self-serve pricing.

## 2. Architecture

```text
External Provider (Sportmonks v2.0)
  -> CricketDataProvider Adapter (server-side only, api_token protected)
  -> RealMatchSyncService (dedupe by sourceEventId, in-place corrections, freshness calculation)
  -> PostgreSQL (mode='real', UNIQUE(provider, providerMatchId), UNIQUE(matchId, sourceEventId))
  -> Event Bus / Redis Pub/Sub -> WebSocket Hub -> Next.js Frontend
```

### Strict Mode Isolation

- **`mode = 'real'`:** Provider-backed matches only. Simulator endpoints (`POST /api/matches/:id/simulate`) explicitly reject real matches with HTTP **`403 SIMULATOR_FORBIDDEN_ON_REAL_MATCH`**.
- **`mode = 'demo'`:** Existing simulator match (`/match/demo`) clearly labelled **`DEMO MODE`**. Never appears on the homepage real-match listing (`/`).

### Zero Fake Fallback Policy

- When `CRICKET_API_KEY` is missing or a placeholder, `UnconfiguredCricketProvider` returns `configured: false` and empty arrays `[]` (and `503 PROVIDER_NOT_CONFIGURED` on detail routes).
- Homepage displays **`Live Cricket Data Provider Not Configured`** or **`No live matches currently available`** — never fabricated matches.
- `apps/web/tests/real-data-ui.test.ts` enforces zero mock-cricket leaks on all real-mode frontend surfaces.

## 3. Environment Setup (API Server Only)

Add to `.env` (never commit `.env`; never prefix with `NEXT_PUBLIC_`):

```env
CRICKET_PROVIDER=sportmonks
CRICKET_API_KEY=<your-sportmonks-api-token>
CRICKET_API_BASE_URL=https://cricket.sportmonks.com/api/v2.0
CRICKET_SYNC_INTERVAL_MS=15000
```

At default `15000ms` polling, sync uses ~240 calls/hour for match discovery (well within Sportmonks' 2,000 calls/hour limit). Adjust upward when tracking many simultaneous live fixtures.

## 4. API Routes (`/api/live/*`)

- `GET /api/live/status` — Provider configuration, capabilities, and last sync error (never exposes token).
- `GET /api/live/matches?filter=live|upcoming|recent&format=all|T20|ODI|TEST&category=all|international|domestic`
- `GET /api/live/matches/:id`
- `GET /api/live/matches/:id/scorecard`
- `GET /api/live/matches/:id/balls`
- `GET /api/live/matches/:id/commentary`
- `GET /api/live/matches/:id/playing-xi`
- `GET /api/live/players/:playerId` & `/stats`
- `GET /api/live/series/:seriesId` & `/standings`

## 5. Known Limitations & Remaining Requirement

- **Live provider credentials not yet configured:** No `CRICKET_API_KEY` is present in `.env`. Automated tests verify the adapter using deterministic Sportmonks fixtures (`apps/api/tests/sportmonks.provider.test.ts`). **Do not mark live integration verified until a real token is configured and live responses are inspected.**
- **Prose commentary:** Sportmonks v2.0 supplies ball outcome labels rather than rich human commentary; pair with a valid `GEMINI_API_KEY` to enable async Gemini commentary.
- **Commercial licensing:** Confirm Sportmonks' redistribution/logo display terms before any public commercial launch.
