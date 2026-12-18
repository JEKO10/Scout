CREATE TABLE "trend_snapshots" (
	"profileId" uuid,
	"trendKey" text,
	"day" date,
	"label" text NOT NULL,
	"memberKeys" text[] DEFAULT '{}'::text[] NOT NULL,
	"computedAt" timestamp with time zone NOT NULL,
	"postsOnDay" integer NOT NULL,
	"postsInWindow" integer NOT NULL,
	"postsLast24h" integer NOT NULL,
	"authorCount" integer NOT NULL,
	"status" "trend_status" NOT NULL,
	"confidence" "trend_confidence" NOT NULL,
	"comparable" boolean NOT NULL,
	"scanHours" smallint NOT NULL,
	"sourceCount" smallint,
	"lastPostAt" timestamp with time zone NOT NULL,
	"method" smallint DEFAULT 1 NOT NULL,
	CONSTRAINT "trend_snapshots_pkey" PRIMARY KEY("profileId","trendKey","day"),
	CONSTRAINT "trend_snapshots_counts" CHECK ("postsOnDay" >= 0 and "postsInWindow" >= 0 and "postsLast24h" >= 0 and "authorCount" >= 0 and "scanHours" between 0 and 24)
);
--> statement-breakpoint
ALTER TABLE "peer_post_stats" ADD COLUMN "metricsFetchedAt" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "x_posts" ADD COLUMN "metricsFetchedAt" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "trend_snapshots_day_index" ON "trend_snapshots" ("day");--> statement-breakpoint
ALTER TABLE "trend_snapshots" ADD CONSTRAINT "trend_snapshots_profileId_profiles_id_fkey" FOREIGN KEY ("profileId") REFERENCES "profiles"("id") ON DELETE CASCADE;