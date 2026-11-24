CREATE TABLE "activity_days" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"returning" boolean DEFAULT false NOT NULL,
	CONSTRAINT "activity_days_user_id_day_pk" PRIMARY KEY("user_id","day")
);
--> statement-breakpoint
CREATE TABLE "event_seen" (
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"day" date NOT NULL,
	CONSTRAINT "event_seen_user_id_kind_subject_id_day_pk" PRIMARY KEY("user_id","kind","subject_id","day"),
	CONSTRAINT "event_seen_kind_check" CHECK ("event_seen"."kind" in ('impression', 'play', 'complete', 'profile_visit'))
);
--> statement-breakpoint
CREATE TABLE "post_stats_daily" (
	"post_id" uuid NOT NULL,
	"day" date NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"plays" integer DEFAULT 0 NOT NULL,
	"completions" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "post_stats_daily_post_id_day_pk" PRIMARY KEY("post_id","day"),
	CONSTRAINT "post_stats_nonneg_check" CHECK ("post_stats_daily"."impressions" >= 0 and "post_stats_daily"."plays" >= 0 and "post_stats_daily"."completions" >= 0)
);
--> statement-breakpoint
CREATE TABLE "post_tags" (
	"post_id" uuid NOT NULL,
	"tag" text NOT NULL,
	CONSTRAINT "post_tags_post_id_tag_pk" PRIMARY KEY("post_id","tag"),
	CONSTRAINT "post_tags_len_check" CHECK (char_length("post_tags"."tag") between 2 and 40)
);
--> statement-breakpoint
CREATE TABLE "profile_visits_daily" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"visits" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "profile_visits_daily_user_id_day_pk" PRIMARY KEY("user_id","day")
);
--> statement-breakpoint
ALTER TABLE "user_preferences" ADD COLUMN "analytics_opt_out" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "activity_days" ADD CONSTRAINT "activity_days_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_seen" ADD CONSTRAINT "event_seen_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_stats_daily" ADD CONSTRAINT "post_stats_daily_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_tags" ADD CONSTRAINT "post_tags_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_visits_daily" ADD CONSTRAINT "profile_visits_daily_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_days_day_idx" ON "activity_days" USING btree ("day");--> statement-breakpoint
CREATE INDEX "event_seen_day_idx" ON "event_seen" USING btree ("day");--> statement-breakpoint
CREATE INDEX "post_stats_day_idx" ON "post_stats_daily" USING btree ("day");--> statement-breakpoint
CREATE INDEX "post_tags_tag_idx" ON "post_tags" USING btree ("tag","post_id");--> statement-breakpoint
CREATE INDEX "posts_fts_idx" ON "posts" USING gin (to_tsvector('simple', coalesce("body", ''))) WHERE "posts"."parent_id" is null and "posts"."status" = 'published';--> statement-breakpoint
CREATE INDEX "posts_discover_idx" ON "posts" USING btree ("published_at" desc,"kind","voice_kind") WHERE "posts"."parent_id" is null and "posts"."status" = 'published' and "posts"."audience" = 'public';--> statement-breakpoint
CREATE INDEX "profiles_handle_prefix_idx" ON "profiles" USING btree ("handle" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "profiles_display_prefix_idx" ON "profiles" USING btree (lower("display_name") text_pattern_ops);
--> statement-breakpoint
-- Backfill hashtags for posts that already exist (new posts are tagged by the application).
INSERT INTO "post_tags" ("post_id", "tag")
SELECT DISTINCT p."id", lower(m[1]) FROM "posts" p, regexp_matches(coalesce(p."body", ''), '#([[:alnum:]_]{2,40})', 'g') AS m
WHERE p."parent_id" IS NULL
ON CONFLICT DO NOTHING;
