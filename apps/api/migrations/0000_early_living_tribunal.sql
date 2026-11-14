CREATE TABLE "profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"handle" text NOT NULL,
	"display_name" text NOT NULL,
	"bio" text,
	"country_code" text,
	"primary_language" text,
	"time_zone" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profiles_handle_format_check" CHECK ("profiles"."handle" ~ '^[a-z][a-z0-9_]{2,29}$'),
	CONSTRAINT "profiles_display_name_length_check" CHECK (char_length("profiles"."display_name") between 1 and 60),
	CONSTRAINT "profiles_bio_length_check" CHECK ("profiles"."bio" is null or char_length("profiles"."bio") <= 280),
	CONSTRAINT "profiles_country_code_check" CHECK ("profiles"."country_code" is null or "profiles"."country_code" ~ '^[A-Z]{2}$')
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "users_status_check" CHECK ("users"."status" in ('active', 'suspended', 'deactivated'))
);
--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "profiles_handle_lower_uidx" ON "profiles" USING btree (lower("handle"));