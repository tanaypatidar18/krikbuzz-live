-- Enable anonymous guest participation in Fan Zone chat via the existing SHA-256-hashed HttpOnly cookie token.
-- Additive and non-destructive: preserves all existing chat messages and enforces a strict single-owner invariant.

ALTER TABLE "chat_messages" ALTER COLUMN "user_id" DROP NOT NULL;

ALTER TABLE "chat_messages"
  ADD COLUMN "guest_token_hash" TEXT,
  ADD COLUMN "guest_display_name" VARCHAR(32);

CREATE INDEX "chat_messages_guest_token_hash_created_at_idx"
  ON "chat_messages"("guest_token_hash", "created_at");

ALTER TABLE "chat_messages"
  ADD CONSTRAINT "chat_messages_single_owner_check"
  CHECK (
    ("user_id" IS NOT NULL AND "guest_token_hash" IS NULL)
    OR ("user_id" IS NULL AND "guest_token_hash" IS NOT NULL)
  );
