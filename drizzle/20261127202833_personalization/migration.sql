ALTER TABLE "profiles" ADD COLUMN "personalizationEnabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "learnedRejectedKeys" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "learningPauses" jsonb DEFAULT '[]' NOT NULL;