CREATE TABLE "agent_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"profileId" uuid NOT NULL,
	"type" text NOT NULL,
	"role" text NOT NULL,
	"planId" uuid,
	"sourceKey" text NOT NULL,
	"requestId" uuid NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"paid" boolean DEFAULT false NOT NULL,
	"draftId" uuid,
	"result" jsonb,
	"error" text,
	"startedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"finishedAt" timestamp with time zone,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_tasks_type" CHECK ("type" in ('prepare_content', 'research_brief', 'lead_brief')),
	CONSTRAINT "agent_tasks_status" CHECK ("status" in ('running', 'succeeded', 'insufficient', 'failed', 'interrupted'))
);
--> statement-breakpoint
CREATE INDEX "agent_tasks_profileId_createdAt_index" ON "agent_tasks" ("profileId","createdAt" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "agent_tasks_request" ON "agent_tasks" ("profileId","requestId");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_tasks_one_running" ON "agent_tasks" ("profileId","type","sourceKey") WHERE "status" = 'running';--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_profileId_profiles_id_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_planId_autopilot_plans_id_fkey" FOREIGN KEY ("planId") REFERENCES "autopilot_plans"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_draftId_content_drafts_id_fkey" FOREIGN KEY ("draftId") REFERENCES "content_drafts"("id") ON DELETE SET NULL;