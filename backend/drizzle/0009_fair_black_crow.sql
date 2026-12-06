CREATE TABLE "booking_categories" (
	"user_id" uuid NOT NULL,
	"booking_id" text NOT NULL,
	"category_id" uuid NOT NULL,
	CONSTRAINT "booking_categories_user_id_booking_id_pk" PRIMARY KEY("user_id","booking_id")
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"colour" integer NOT NULL,
	"built_in" text,
	CONSTRAINT "categories_user_built_in_unique" UNIQUE("user_id","built_in"),
	CONSTRAINT "categories_id_user_unique" UNIQUE("id","user_id"),
	CONSTRAINT "categories_colour_check" CHECK ("categories"."colour" between 1 and 10),
	CONSTRAINT "categories_built_in_check" CHECK ("categories"."built_in" in ('transfer'))
);
--> statement-breakpoint
ALTER TABLE "booking_categories" ADD CONSTRAINT "booking_categories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_categories" ADD CONSTRAINT "booking_categories_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_categories" ADD CONSTRAINT "booking_categories_category_fk" FOREIGN KEY ("category_id","user_id") REFERENCES "public"."categories"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "booking_categories_category_id_idx" ON "booking_categories" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "booking_categories_booking_id_idx" ON "booking_categories" USING btree ("booking_id");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_user_name_unique" ON "categories" USING btree ("user_id",lower("name"));