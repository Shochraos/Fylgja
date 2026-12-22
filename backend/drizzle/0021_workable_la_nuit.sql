CREATE TABLE "category_refusals" (
	"user_id" uuid NOT NULL,
	"booking_id" text NOT NULL,
	CONSTRAINT "category_refusals_user_id_booking_id_pk" PRIMARY KEY("user_id","booking_id")
);
--> statement-breakpoint
CREATE TABLE "category_sorting" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"ran_at" timestamp with time zone,
	"model" text,
	"set_count" integer DEFAULT 0 NOT NULL,
	"suggested_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "category_sorting_model_check" CHECK ("category_sorting"."model" in ('notEnough', 'learning', 'suggests', 'sets', 'unavailable'))
);
--> statement-breakpoint
CREATE TABLE "category_suggestions" (
	"user_id" uuid NOT NULL,
	"booking_id" text NOT NULL,
	"category_id" uuid NOT NULL,
	CONSTRAINT "category_suggestions_user_id_booking_id_pk" PRIMARY KEY("user_id","booking_id")
);
--> statement-breakpoint
ALTER TABLE "booking_categories" ADD COLUMN "source" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "category_refusals" ADD CONSTRAINT "category_refusals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_refusals" ADD CONSTRAINT "category_refusals_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_sorting" ADD CONSTRAINT "category_sorting_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_suggestions" ADD CONSTRAINT "category_suggestions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_suggestions" ADD CONSTRAINT "category_suggestions_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_suggestions" ADD CONSTRAINT "category_suggestions_category_fk" FOREIGN KEY ("category_id","user_id") REFERENCES "public"."categories"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "category_refusals_booking_id_idx" ON "category_refusals" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "category_suggestions_category_id_idx" ON "category_suggestions" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "category_suggestions_booking_id_idx" ON "category_suggestions" USING btree ("booking_id");--> statement-breakpoint
ALTER TABLE "booking_categories" ADD CONSTRAINT "booking_categories_source_check" CHECK ("booking_categories"."source" in ('user', 'payee', 'model'));