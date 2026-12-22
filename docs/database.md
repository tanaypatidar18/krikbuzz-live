# Krikbuzz Live — Database Architecture

PostgreSQL (managed via **Prisma 6**) is the system of record for all Krikbuzz Live domain entities.

## 1. Entity Relationship Diagram

```mermaid
erDiagram
  User ||--o{ Prediction : submits
  User ||--o{ ChatMessage : writes
  Match ||--o{ Innings : contains
  Match ||--o{ Ball : records
  Match ||--o{ Prediction : targets
  Match ||--o{ ChatMessage : hosts
  Innings ||--o{ Ball : groups
  Ball ||--o| Commentary : describes
```

## 2. Models & Constraints

Schema source: [`prisma/schema.prisma`](../prisma/schema.prisma)  
Initial SQL migration: [`prisma/migrations/20261222000000_init/migration.sql`](../prisma/migrations/20261222000000_init/migration.sql)

| Model         | Table           | Key Constraints & Indexes                                                                                                                                                  |
| ------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `User`        | `users`         | UUID PK, unique `email`, `role` (`fan` \| `admin`, default `fan`), `password_hash`, index on `role`                                                                        |
| `Match`       | `matches`       | UUID PK, `status` enum, `current_innings`, `current_cycle`, composite index `(status, created_at)`                                                                         |
| `Innings`     | `innings`       | UUID PK, FK → `matches` (`CASCADE`), unique `(match_id, innings_number)`, index `(match_id, status)`                                                                       |
| `Ball`        | `balls`         | UUID PK, FK → `matches` (`CASCADE`), FK → `innings` (`CASCADE`), **unique `(match_id, seq)`**, indexes `(innings_id, over_number, ball_number)` & `(match_id, created_at)` |
| `Prediction`  | `predictions`   | UUID PK, FK → `users` (`CASCADE`), FK → `matches` (`CASCADE`), `bucket` enum (`0-5`, `6-10`, `11+`), **unique `(user_id, match_id, innings, over)`**                       |
| `ChatMessage` | `chat_messages` | UUID PK, FK → `users` (`CASCADE`), FK → `matches` (`CASCADE`), `text` (`VARCHAR(500)`), indexes `(match_id, created_at)` & `(user_id, created_at)`                         |
| `Commentary`  | `commentaries`  | UUID PK, FK → `balls` (`CASCADE`), **unique `ball_id`**, `status` enum (`pending` \| `ready` \| `failed`), index `(status, seq)`                                           |

> **Security rule:** `password_hash` is stored strictly in PostgreSQL and must never be returned by any API endpoint or logged.

## 3. Commands

```bash
# Validate Prisma schema syntax
pnpm db:validate

# Generate Prisma Client
pnpm db:generate

# Local development migration (requires running PostgreSQL + .env)
pnpm db:migrate

# Production / CI migration deployment (non-interactive, safe)
pnpm db:migrate:deploy

# Run idempotent seed (demo match + optional controlled admin bootstrap)
pnpm db:seed

# Inspect database in Prisma Studio
pnpm db:studio
```

## 4. Safe Seed & Admin Bootstrap

[`prisma/seed.ts`](../prisma/seed.ts) is idempotent (`upsert` with `update: {}`):

1. Always ensures the demo fixture match (`Coastal T20 Cup · Match 14`) and two initial innings exist.
2. Creates a bootstrap `admin` account **only** if `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` (12+ characters) are explicitly set in the private environment. Admin accounts can **never** be created through public signup.

## 5. Supabase & Vercel PostgreSQL Setup

- **Project:** `krikbuzz-live` (region: **`ap-south-1` / Mumbai**, PostgreSQL 17.12, ref: `aycziafyhsmfjkfrumjv`)
- **Row-Level Security (RLS):** Enabled on all 7 `public` tables via `20261222000001_enable_rls_default_deny` with **no public policies** (default-deny for Supabase Data API `anon`/`authenticated` keys). The Express + Prisma backend connects via the `postgres` role (which bypasses RLS).
- **`DATABASE_URL` (runtime / serverless):** Supabase **Supavisor Transaction Pooler** (`port 6543`, IPv4-compatible) with `?pgbouncer=true&connection_limit=1` appended:
  ```text
  postgresql://postgres.<project-ref>:<DB_PASSWORD>@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?pgbouncer=true&connection_limit=1
  ```
- **`DIRECT_URL` (migrations):** Supabase **Direct** (`db.<project-ref>.supabase.co:5432`, IPv6) or **Supavisor Session Pooler** (`aws-0-ap-south-1.pooler.supabase.com:5432`, IPv4-only networks):
  ```text
  postgresql://postgres.<project-ref>:<DB_PASSWORD>@aws-0-ap-south-1.pooler.supabase.com:5432/postgres
  ```
- **`TEST_DATABASE_URL`:** Point to a **separate isolated test database** (never run destructive/cleanup test suites against production data).
- **Syncing Prisma migration history:** Because initial DDL and RLS migrations were applied via Supabase MCP, mark them resolved once your local `.env` is configured:
  ```bash
  pnpm exec prisma migrate resolve --applied 20261222000000_init --schema=prisma/schema.prisma
  pnpm exec prisma migrate resolve --applied 20261222000001_enable_rls_default_deny --schema=prisma/schema.prisma
  pnpm exec prisma migrate status --schema=prisma/schema.prisma
  ```
- Never run `prisma migrate dev` or destructive resets against production data.
- Note: Verify the exact pooler hostname prefix (e.g. `aws-0-ap-south-1` vs `aws-1-ap-south-1`) directly inside Supabase Dashboard → **Connect**.
