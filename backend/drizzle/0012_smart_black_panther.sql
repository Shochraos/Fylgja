CREATE TABLE "user_photos" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"content_type" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "user_photos_content_type_check" CHECK ("user_photos"."content_type" in ('image/png', 'image/jpeg')),
	CONSTRAINT "user_photos_bytes_check" CHECK (octet_length("user_photos"."bytes") between 1 and 2097152)
);
--> statement-breakpoint
CREATE TABLE "user_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"locale" text NOT NULL,
	"week_start" text NOT NULL,
	"theme" text NOT NULL,
	"colour_scheme" text NOT NULL,
	"start_page" text NOT NULL,
	"hide_amounts" boolean NOT NULL,
	"compact_tables" boolean NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "user_preferences_locale_check" CHECK ("user_preferences"."locale" in ('en-DE', 'en-GB', 'en-US', 'de-DE')),
	CONSTRAINT "user_preferences_week_start_check" CHECK ("user_preferences"."week_start" in ('monday', 'sunday')),
	CONSTRAINT "user_preferences_theme_check" CHECK ("user_preferences"."theme" in ('system', 'light', 'dark')),
	CONSTRAINT "user_preferences_colour_scheme_check" CHECK ("user_preferences"."colour_scheme" in ('mono', 'kanagawa', 'catppuccin', 'nord', 'gruvbox', 'rose-pine', 'petrol')),
	CONSTRAINT "user_preferences_start_page_check" CHECK ("user_preferences"."start_page" in ('dashboard', 'categories', 'forecast'))
);
--> statement-breakpoint
CREATE TABLE "user_view_options" (
	"user_id" uuid NOT NULL,
	"page" text NOT NULL,
	"options" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "user_view_options_user_id_page_pk" PRIMARY KEY("user_id","page"),
	CONSTRAINT "user_view_options_page_check" CHECK ("user_view_options"."page" in ('dashboard', 'categories'))
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "password_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user_photos" ADD CONSTRAINT "user_photos_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_view_options" ADD CONSTRAINT "user_view_options_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;