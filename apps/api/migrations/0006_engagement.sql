CREATE TABLE "post_reactions" (
	"post_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "post_reactions_post_id_user_id_pk" PRIMARY KEY("post_id","user_id"),
	CONSTRAINT "post_reactions_kind_check" CHECK ("post_reactions"."kind" in ('like', 'love', 'laugh', 'moved'))
);
--> statement-breakpoint
CREATE TABLE "reposts" (
	"post_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reposts_post_id_user_id_pk" PRIMARY KEY("post_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "reply_policy" text DEFAULT 'everyone' NOT NULL;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "challenge" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "voice_style" jsonb;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "context_post_id" uuid;--> statement-breakpoint
ALTER TABLE "post_reactions" ADD CONSTRAINT "post_reactions_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_reactions" ADD CONSTRAINT "post_reactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reposts" ADD CONSTRAINT "reposts_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reposts" ADD CONSTRAINT "reposts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "post_reactions_post_idx" ON "post_reactions" USING btree ("post_id","kind");--> statement-breakpoint
CREATE INDEX "post_reactions_user_idx" ON "post_reactions" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "reposts_user_idx" ON "reposts" USING btree ("user_id","created_at" desc);--> statement-breakpoint
CREATE INDEX "reposts_post_idx" ON "reposts" USING btree ("post_id");--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_context_post_id_posts_id_fk" FOREIGN KEY ("context_post_id") REFERENCES "public"."posts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "posts_recent_replies_idx" ON "posts" USING btree ("published_at" desc) WHERE "posts"."parent_id" is not null and "posts"."status" = 'published';--> statement-breakpoint
CREATE INDEX "posts_challenges_idx" ON "posts" USING btree ("published_at" desc,"id") WHERE "posts"."challenge" and "posts"."status" = 'published';--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_reply_policy_check" CHECK ("posts"."reply_policy" in ('everyone', 'followers', 'nobody'));--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_challenge_check" CHECK (not "posts"."challenge" or ("posts"."parent_id" is null and "posts"."kind" <> 'video'));--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_style_check" CHECK ("posts"."voice_style" is null or "posts"."voice_kind" = 'musical');