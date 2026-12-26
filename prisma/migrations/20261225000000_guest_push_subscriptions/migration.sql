-- Support secure guest (no-account) Wicket Push subscriptions via hashed HttpOnly cookie token.
-- Preserves single-owner invariant: each row belongs either to an authenticated user OR a guest token.

ALTER TABLE "push_subscriptions" ALTER COLUMN "user_id" DROP NOT NULL;

ALTER TABLE "push_subscriptions" ADD COLUMN "guest_token_hash" TEXT;

CREATE INDEX "push_subscriptions_guest_token_hash_enabled_idx"
  ON "push_subscriptions"("guest_token_hash", "enabled");

ALTER TABLE "push_subscriptions"
  ADD CONSTRAINT "push_subscriptions_single_owner_check"
  CHECK (
    ("user_id" IS NOT NULL AND "guest_token_hash" IS NULL)
    OR ("user_id" IS NULL AND "guest_token_hash" IS NOT NULL)
  );
