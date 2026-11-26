CREATE TYPE "beta_request_status" AS ENUM('new', 'invited', 'declined');--> statement-breakpoint
CREATE TABLE "beta_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"email" text NOT NULL UNIQUE,
	"xHandle" text,
	"useCase" text,
	"status" "beta_request_status" DEFAULT 'new'::"beta_request_status" NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "public_rate_limits" (
	"key" text,
	"windowStart" timestamp with time zone,
	"hits" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "public_rate_limits_pkey" PRIMARY KEY("key","windowStart")
);
--> statement-breakpoint
CREATE INDEX "beta_requests_createdAt_index" ON "beta_requests" ("createdAt" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "public_rate_limits_windowStart_index" ON "public_rate_limits" ("windowStart");