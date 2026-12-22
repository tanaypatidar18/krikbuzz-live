-- Krikbuzz Live uses Express + Prisma (`postgres` role bypasses RLS).
-- Enable RLS with no public policies so PostgREST / Data API keys
-- (`anon`, `authenticated`) are default-denied on all application tables.
ALTER TABLE "public"."users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."matches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."innings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."balls" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."predictions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."chat_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."commentaries" ENABLE ROW LEVEL SECURITY;
