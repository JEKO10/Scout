CREATE TABLE "x_handle_cache" (
	"handle" text PRIMARY KEY,
	"platformUserId" text NOT NULL,
	"canonicalHandle" text NOT NULL,
	"displayName" text,
	"avatarUrl" text,
	"fetchedAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "x_handle_cache_platformUserId_index" ON "x_handle_cache" ("platformUserId");--> statement-breakpoint
CREATE INDEX "x_handle_cache_fetchedAt_index" ON "x_handle_cache" ("fetchedAt");