-- Enable anonymous guest prediction participation via SHA-256-hashed HttpOnly cookie token.
-- Additive and non-destructive: preserves all existing authenticated predictions and enforces
-- a strict single-owner invariant (either authenticated user OR anonymous guest).

ALTER TABLE "predictions" ALTER COLUMN "user_id" DROP NOT NULL;

ALTER TABLE "predictions"
  ADD COLUMN "guest_token_hash" TEXT,
  ADD COLUMN "guest_display_name" VARCHAR(32);

CREATE UNIQUE INDEX "predictions_guest_token_hash_match_id_innings_over_key"
  ON "predictions"("guest_token_hash", "match_id", "innings", "over");

CREATE INDEX "predictions_guest_token_hash_created_at_idx"
  ON "predictions"("guest_token_hash", "created_at");

ALTER TABLE "predictions"
  ADD CONSTRAINT "predictions_single_owner_check"
  CHECK (
    ("user_id" IS NOT NULL AND "guest_token_hash" IS NULL)
    OR ("user_id" IS NULL AND "guest_token_hash" IS NOT NULL)
  );
