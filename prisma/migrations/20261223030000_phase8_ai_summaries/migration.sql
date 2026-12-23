-- Phase 8 additive migration: durable retry columns on `commentaries` and
-- persisted `innings_summaries` table (exactly 3 verified highlights per innings).
-- Non-destructive; preserves all existing data and default-deny RLS.

ALTER TABLE "commentaries"
  ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "last_error" TEXT,
  ADD COLUMN "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

DROP INDEX IF EXISTS "commentaries_status_seq_idx";
CREATE INDEX "commentaries_status_next_attempt_at_seq_idx"
  ON "commentaries"("status", "next_attempt_at", "seq");

CREATE TABLE "innings_summaries" (
  "id" UUID NOT NULL,
  "match_id" UUID NOT NULL,
  "innings_number" INTEGER NOT NULL,
  "highlights" JSONB NOT NULL,
  "status" "CommentaryStatus" NOT NULL DEFAULT 'ready',
  "generated_by" VARCHAR(32) NOT NULL DEFAULT 'deterministic',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "innings_summaries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "innings_summaries_match_id_fkey"
    FOREIGN KEY ("match_id") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "innings_summaries_match_id_innings_number_key"
  ON "innings_summaries"("match_id", "innings_number");

CREATE INDEX "innings_summaries_match_id_status_idx"
  ON "innings_summaries"("match_id", "status");

-- Default-deny RLS matching all other public tables (Prisma `postgres` role bypasses RLS).
ALTER TABLE "public"."innings_summaries" ENABLE ROW LEVEL SECURITY;
