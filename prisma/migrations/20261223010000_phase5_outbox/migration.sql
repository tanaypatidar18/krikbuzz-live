-- Phase 5 additive migration: transactional outbox table for reliable post-commit
-- event broadcasting over Redis Pub/Sub. Non-destructive.

CREATE TYPE "OutboxStatus" AS ENUM ('pending', 'published', 'failed');

CREATE TABLE "outbox_events" (
  "id" UUID NOT NULL,
  "match_id" UUID NOT NULL,
  "seq" INTEGER NOT NULL,
  "event_type" VARCHAR(40) NOT NULL,
  "payload" JSONB NOT NULL,
  "status" "OutboxStatus" NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "last_error" TEXT,
  "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "published_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "outbox_events_match_id_fkey"
    FOREIGN KEY ("match_id") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "outbox_events_match_id_event_type_seq_key"
  ON "outbox_events"("match_id", "event_type", "seq");

CREATE INDEX "outbox_events_status_next_attempt_at_seq_idx"
  ON "outbox_events"("status", "next_attempt_at", "seq");

-- Default-deny RLS matching all other public tables (Prisma `postgres` role bypasses RLS).
ALTER TABLE "public"."outbox_events" ENABLE ROW LEVEL SECURITY;
