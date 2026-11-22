CREATE TABLE "posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"author_id" uuid NOT NULL,
	"parent_id" uuid,
	"kind" text NOT NULL,
	"body" text,
	"audience" text,
	"status" text NOT NULL,
	"failure_reason" text,
	"voice_key" text,
	"voice_seconds" integer,
	"voice_kind" text,
	"video_key" text,
	"thumb_key" text,
	"video_seconds" integer,
	"video_width" integer,
	"video_height" integer,
	"image_key" text,
	"client_id" uuid,
	"published_at" timestamp with time zone,
	"edited_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "posts_kind_check" CHECK ("posts"."kind" in ('text', 'voice', 'video')),
	CONSTRAINT "posts_status_check" CHECK ("posts"."status" in ('draft', 'processing', 'published', 'failed')),
	CONSTRAINT "posts_audience_check" CHECK ("posts"."audience" is null or "posts"."audience" in ('public', 'followers', 'private')),
	CONSTRAINT "posts_voice_kind_check" CHECK ("posts"."voice_kind" is null or "posts"."voice_kind" in ('natural', 'musical')),
	CONSTRAINT "posts_body_len_check" CHECK ("posts"."body" is null or char_length("posts"."body") <= 1000),
	CONSTRAINT "posts_shape_check" CHECK (("posts"."parent_id" is null and "posts"."audience" is not null)
          or ("posts"."parent_id" is not null and "posts"."audience" is null and "posts"."status" = 'published' and "posts"."kind" <> 'video')),
	CONSTRAINT "posts_draft_check" CHECK ("posts"."status" <> 'draft' or ("posts"."kind" = 'text' and "posts"."parent_id" is null)),
	CONSTRAINT "posts_published_check" CHECK ("posts"."status" <> 'published' or "posts"."published_at" is not null),
	CONSTRAINT "posts_content_check" CHECK (("posts"."kind" = 'text' and "posts"."body" is not null)
          or ("posts"."kind" = 'voice' and ("posts"."status" <> 'published' or ("posts"."voice_key" is not null and "posts"."voice_seconds" is not null and "posts"."voice_kind" is not null)))
          or ("posts"."kind" = 'video' and ("posts"."status" <> 'published' or ("posts"."video_key" is not null and "posts"."thumb_key" is not null))))
);
--> statement-breakpoint
ALTER TABLE "reports" DROP CONSTRAINT "reports_target_check";--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "post_id" uuid;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_parent_id_posts_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "posts_client_dedupe_idx" ON "posts" USING btree ("author_id","client_id") WHERE "posts"."client_id" is not null;--> statement-breakpoint
CREATE INDEX "posts_author_idx" ON "posts" USING btree ("author_id","published_at" desc,"id");--> statement-breakpoint
CREATE INDEX "posts_latest_idx" ON "posts" USING btree ("published_at" desc,"id") WHERE "posts"."parent_id" is null and "posts"."status" = 'published';--> statement-breakpoint
CREATE INDEX "posts_replies_idx" ON "posts" USING btree ("parent_id","published_at","id") WHERE "posts"."parent_id" is not null;--> statement-breakpoint
CREATE INDEX "posts_stuck_idx" ON "posts" USING btree ("updated_at") WHERE "posts"."status" in ('processing', 'failed');--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_target_check" CHECK ("reports"."target_type" in ('user', 'message', 'conversation', 'post'));