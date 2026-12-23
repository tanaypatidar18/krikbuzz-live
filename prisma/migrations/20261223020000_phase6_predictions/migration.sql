-- Phase 6 additive migration: prediction scoring status, actual runs, points,
-- scored timestamp, and composite index for over scoring & leaderboard queries.
-- Non-destructive; preserves existing rows and UNIQUE(user_id, match_id, innings, over).

CREATE TYPE "PredictionStatus" AS ENUM ('pending', 'exact', 'adjacent', 'missed');

ALTER TABLE "predictions"
  ADD COLUMN "status" "PredictionStatus" NOT NULL DEFAULT 'pending',
  ADD COLUMN "actual_runs" INTEGER,
  ADD COLUMN "points_awarded" INTEGER,
  ADD COLUMN "scored_at" TIMESTAMP(3);

CREATE INDEX "predictions_match_id_status_innings_over_idx"
  ON "predictions"("match_id", "status", "innings", "over");
