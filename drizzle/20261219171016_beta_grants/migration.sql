CREATE TABLE "beta_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"email" text NOT NULL,
	"userId" text,
	"plan" "plan",
	"grantedBy" text NOT NULL,
	"note" text,
	"expiresAt" timestamp with time zone,
	"acceptedAt" timestamp with time zone,
	"revokedAt" timestamp with time zone,
	"revokedReason" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "beta_grants_email" CHECK ("email" = lower(btrim("email")) and "email" <> ''),
	CONSTRAINT "beta_grants_plan" CHECK ("plan" is null or "plan" = 'starter'),
	CONSTRAINT "beta_grants_starter_ends" CHECK ("plan" is null or "expiresAt" is not null),
	CONSTRAINT "beta_grants_claim" CHECK (("userId" is null) = ("acceptedAt" is null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "beta_grants_open_email" ON "beta_grants" ("email") WHERE "revokedAt" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "beta_grants_open_user" ON "beta_grants" ("userId") WHERE "revokedAt" is null;--> statement-breakpoint
CREATE INDEX "beta_grants_user_index" ON "beta_grants" ("userId");--> statement-breakpoint
CREATE INDEX "beta_grants_expires_index" ON "beta_grants" ("expiresAt");