-- Phase 9 additive migration: Web Push subscriptions for opted-in wicket alerts.
-- Non-destructive; enables default-deny RLS matching all other public tables.

CREATE TABLE "push_subscriptions" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "match_id" UUID,
  "endpoint" TEXT NOT NULL,
  "p256dh" TEXT NOT NULL,
  "auth" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "push_subscriptions_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "push_subscriptions_endpoint_key"
  ON "push_subscriptions"("endpoint");

CREATE INDEX "push_subscriptions_user_id_enabled_idx"
  ON "push_subscriptions"("user_id", "enabled");

CREATE INDEX "push_subscriptions_match_id_enabled_idx"
  ON "push_subscriptions"("match_id", "enabled");

-- Default-deny RLS matching all other public tables (Prisma `postgres` role bypasses RLS).
ALTER TABLE "public"."push_subscriptions" ENABLE ROW LEVEL SECURITY;
