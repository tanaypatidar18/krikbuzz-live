-- Phase 4 additive migration: cricket simulator metadata, ball extra/dismissal
-- columns for exact scoreboard reconstruction, and DB-backed lease lock table.
-- Non-destructive: adds nullable/defaulted columns and one new table.

CREATE TYPE "ExtraType" AS ENUM ('none', 'wide', 'no_ball', 'bye', 'leg_bye');

ALTER TABLE "matches"
  ADD COLUMN "slug" VARCHAR(64),
  ADD COLUMN "home_team" VARCHAR(80) NOT NULL DEFAULT 'Mumbai Mariners',
  ADD COLUMN "away_team" VARCHAR(80) NOT NULL DEFAULT 'Bengaluru Strikers',
  ADD COLUMN "overs_per_innings" INTEGER NOT NULL DEFAULT 20,
  ADD COLUMN "max_wickets" INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN "target_runs" INTEGER,
  ADD COLUMN "result_summary" VARCHAR(240);

CREATE UNIQUE INDEX "matches_slug_key" ON "matches"("slug");

ALTER TABLE "balls"
  ADD COLUMN "extra_type" "ExtraType" NOT NULL DEFAULT 'none',
  ADD COLUMN "non_striker" VARCHAR(80),
  ADD COLUMN "dismissed_batter" VARCHAR(80);

CREATE TABLE "simulator_locks" (
  "match_id" UUID NOT NULL,
  "owner_id" VARCHAR(128) NOT NULL,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "acquired_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "simulator_locks_pkey" PRIMARY KEY ("match_id"),
  CONSTRAINT "simulator_locks_match_id_fkey"
    FOREIGN KEY ("match_id") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "simulator_locks_expires_at_idx" ON "simulator_locks"("expires_at");

-- Default-deny RLS matching all other public tables (Prisma `postgres` role bypasses RLS).
ALTER TABLE "public"."simulator_locks" ENABLE ROW LEVEL SECURITY;
