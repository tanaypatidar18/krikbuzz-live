-- CreateEnum
CREATE TYPE "public"."PushJobStatus" AS ENUM ('pending', 'processing', 'sent', 'failed');

-- CreateTable
CREATE TABLE "public"."push_notification_jobs" (
    "id" UUID NOT NULL,
    "match_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "notification_type" VARCHAR(32) NOT NULL DEFAULT 'wicket',
    "payload" JSONB NOT NULL,
    "status" "public"."PushJobStatus" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "worker_id" VARCHAR(128),
    "lease_expires_at" TIMESTAMP(3),
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "delivered_subscription_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "push_notification_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "push_notification_jobs_status_next_attempt_at_idx" ON "public"."push_notification_jobs"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "push_notification_jobs_status_lease_expires_at_idx" ON "public"."push_notification_jobs"("status", "lease_expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "push_notification_jobs_match_id_seq_notification_type_key" ON "public"."push_notification_jobs"("match_id", "seq", "notification_type");

-- AddForeignKey
ALTER TABLE "public"."push_notification_jobs" ADD CONSTRAINT "push_notification_jobs_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Enable default-deny RLS (accessed exclusively by the backend API server role)
ALTER TABLE "public"."push_notification_jobs" ENABLE ROW LEVEL SECURITY;
