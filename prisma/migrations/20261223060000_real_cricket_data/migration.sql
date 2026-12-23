-- CreateEnum
CREATE TYPE "public"."MatchMode" AS ENUM ('real', 'demo');

-- CreateEnum
CREATE TYPE "public"."DataFreshnessStatus" AS ENUM ('live', 'delayed', 'stale', 'syncing', 'completed', 'unavailable');

-- AlterTable: matches (existing rows default safely to mode='demo')
ALTER TABLE "public"."matches"
  ADD COLUMN "mode" "public"."MatchMode" NOT NULL DEFAULT 'demo',
  ADD COLUMN "provider" VARCHAR(40),
  ADD COLUMN "provider_match_id" VARCHAR(128),
  ADD COLUMN "format" VARCHAR(24) NOT NULL DEFAULT 'T20',
  ADD COLUMN "category" VARCHAR(24) NOT NULL DEFAULT 'domestic',
  ADD COLUMN "series_id" VARCHAR(128),
  ADD COLUMN "series_name" VARCHAR(160),
  ADD COLUMN "venue" VARCHAR(160),
  ADD COLUMN "toss_summary" VARCHAR(200),
  ADD COLUMN "freshness_status" "public"."DataFreshnessStatus" NOT NULL DEFAULT 'unavailable',
  ADD COLUMN "provider_updated_at" TIMESTAMP(3),
  ADD COLUMN "last_synced_at" TIMESTAMP(3),
  ADD COLUMN "starting_at" TIMESTAMP(3);

ALTER TABLE "public"."matches"
  ALTER COLUMN "home_team" SET DEFAULT 'Home Team',
  ALTER COLUMN "away_team" SET DEFAULT 'Away Team';

-- AlterTable: balls (provider event identity & correction support)
ALTER TABLE "public"."balls"
  ADD COLUMN "source_event_id" VARCHAR(128),
  ADD COLUMN "source_timestamp" TIMESTAMP(3),
  ADD COLUMN "commentary_text" TEXT,
  ADD COLUMN "is_corrected" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "matches_provider_provider_match_id_key" ON "public"."matches"("provider", "provider_match_id");
CREATE INDEX "matches_mode_status_starting_at_idx" ON "public"."matches"("mode", "status", "starting_at");
CREATE UNIQUE INDEX "balls_match_id_source_event_id_key" ON "public"."balls"("match_id", "source_event_id");
