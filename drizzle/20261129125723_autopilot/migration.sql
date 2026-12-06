CREATE TABLE "autopilot_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"profileId" uuid NOT NULL,
	"goal" text NOT NULL,
	"customGoal" text,
	"template" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"steps" jsonb DEFAULT '[]' NOT NULL,
	"focusTopics" text[] DEFAULT '{}'::text[] NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"activatedAt" timestamp with time zone,
	"completedAt" timestamp with time zone,
	"archivedAt" timestamp with time zone,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "autopilot_plans_profileId_createdAt_index" ON "autopilot_plans" ("profileId","createdAt" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "autopilot_plans_one_open" ON "autopilot_plans" ("profileId") WHERE "status" in ('draft', 'active', 'paused');--> statement-breakpoint
ALTER TABLE "autopilot_plans" ADD CONSTRAINT "autopilot_plans_profileId_profiles_id_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE CASCADE;