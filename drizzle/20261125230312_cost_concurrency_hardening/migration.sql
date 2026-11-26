CREATE TABLE "ai_daily_spend" (
	"day" date PRIMARY KEY,
	"committedMicros" bigint DEFAULT 0 NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"refused" integer DEFAULT 0 NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_generation_leases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"profileId" uuid NOT NULL,
	"operation" text NOT NULL,
	"target" text NOT NULL,
	"owner" uuid NOT NULL,
	"lockedUntil" timestamp with time zone NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_generation_leases_profileId_operation_target_unique" UNIQUE("profileId","operation","target")
);
--> statement-breakpoint
CREATE TABLE "api_spend_months" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"profileId" uuid NOT NULL,
	"month" date NOT NULL,
	"committedMicros" bigint DEFAULT 0 NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"refused" integer DEFAULT 0 NOT NULL,
	"ownPostSyncs" integer DEFAULT 0 NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_spend_months_profileId_month_unique" UNIQUE("profileId","month")
);
--> statement-breakpoint
ALTER TABLE "ai_usage" ADD COLUMN "costMicros" bigint;--> statement-breakpoint
ALTER TABLE "inbox_auto_budgets" ADD COLUMN "committedMicros" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "x_publish_budgets" ADD COLUMN "committedMicros" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_generation_leases" ADD CONSTRAINT "ai_generation_leases_profileId_profiles_id_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "api_spend_months" ADD CONSTRAINT "api_spend_months_profileId_profiles_id_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE CASCADE;--> statement-breakpoint
-- Day 47.1 backfill: existing costs in integer micro-USD. AI usage rounds to the nearest micro (as new rows do);
-- open reservations round up, so a ledger never undercounts.
UPDATE "ai_usage" SET "costMicros" = round(("costUsd" * 1000000)::numeric)::bigint WHERE "costUsd" IS NOT NULL AND "costMicros" IS NULL;--> statement-breakpoint
UPDATE "inbox_auto_budgets" SET "committedMicros" = ceil("committedUsd" * 1000000 - 0.000001)::bigint;--> statement-breakpoint
UPDATE "x_publish_budgets" SET "committedMicros" = ceil("committedUsd" * 1000000 - 0.000001)::bigint;--> statement-breakpoint
-- The current month's overall ledger starts from the AI spend already recorded this month (UTC)
INSERT INTO "api_spend_months" ("profileId", "month", "committedMicros")
SELECT "profileId", (date_trunc('month', now() AT TIME ZONE 'UTC'))::date, sum("costMicros")
FROM "ai_usage"
WHERE "createdAt" >= (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AND "costMicros" IS NOT NULL
GROUP BY "profileId"
ON CONFLICT ("profileId", "month") DO NOTHING;
