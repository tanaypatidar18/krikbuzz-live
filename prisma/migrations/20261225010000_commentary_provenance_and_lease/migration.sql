-- Additive migration: commentary source provenance, provider attribution, and multi-instance job leasing.
-- Safe for existing rows (backfills existing ready/failed statuses without touching data).

CREATE TYPE "CommentarySource" AS ENUM ('pending', 'ai_generated', 'fallback', 'failed');

ALTER TABLE "commentaries"
  ADD COLUMN "source" "CommentarySource" NOT NULL DEFAULT 'pending',
  ADD COLUMN "provider" VARCHAR(32),
  ADD COLUMN "model" VARCHAR(120),
  ADD COLUMN "locked_until" TIMESTAMP(3),
  ADD COLUMN "worker_id" VARCHAR(128);

-- Backfill provenance accurately for pre-existing rows.
UPDATE "commentaries"
SET "source" = 'ai_generated'
WHERE "status" = 'ready' AND "text" <> '';

UPDATE "commentaries"
SET "source" = 'failed'
WHERE "status" = 'failed';

CREATE INDEX "commentaries_status_source_locked_until_next_attempt_at_seq_idx"
  ON "commentaries"("status", "source", "locked_until", "next_attempt_at", "seq");
