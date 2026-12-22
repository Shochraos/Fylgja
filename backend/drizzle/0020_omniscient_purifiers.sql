CREATE TABLE "goal_bookings" (
	"user_id" uuid NOT NULL,
	"booking_id" text NOT NULL,
	"goal_id" uuid NOT NULL,
	"source" text NOT NULL,
	CONSTRAINT "goal_bookings_user_id_booking_id_pk" PRIMARY KEY("user_id","booking_id"),
	CONSTRAINT "goal_bookings_source_check" CHECK ("goal_bookings"."source" in ('user', 'rule'))
);
--> statement-breakpoint
CREATE TABLE "goal_rejections" (
	"goal_id" uuid NOT NULL,
	"booking_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "goal_rejections_goal_id_booking_id_pk" PRIMARY KEY("goal_id","booking_id")
);
--> statement-breakpoint
CREATE TABLE "savings_goals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"target_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"target_day" date,
	"kind" text NOT NULL,
	"account_id" uuid,
	"manual_account_id" uuid,
	"starting_minor" bigint NOT NULL,
	"created_day" date NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "savings_goals_id_user_unique" UNIQUE("id","user_id"),
	CONSTRAINT "savings_goals_target_check" CHECK ("savings_goals"."target_minor" between 1 and 1000000000000),
	CONSTRAINT "savings_goals_starting_check" CHECK ("savings_goals"."starting_minor" between 0 and 1000000000000),
	CONSTRAINT "savings_goals_kind_check" CHECK (("savings_goals"."kind" = 'balance' and "savings_goals"."starting_minor" = 0 and ("savings_goals"."account_id" is null or "savings_goals"."manual_account_id" is null)) or ("savings_goals"."kind" = 'account' and "savings_goals"."manual_account_id" is null) or ("savings_goals"."kind" = 'elsewhere' and "savings_goals"."account_id" is null and "savings_goals"."manual_account_id" is null))
);
--> statement-breakpoint
ALTER TABLE "goal_bookings" ADD CONSTRAINT "goal_bookings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goal_bookings" ADD CONSTRAINT "goal_bookings_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goal_bookings" ADD CONSTRAINT "goal_bookings_goal_fk" FOREIGN KEY ("goal_id","user_id") REFERENCES "public"."savings_goals"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goal_rejections" ADD CONSTRAINT "goal_rejections_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goal_rejections" ADD CONSTRAINT "goal_rejections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goal_rejections" ADD CONSTRAINT "goal_rejections_goal_fk" FOREIGN KEY ("goal_id","user_id") REFERENCES "public"."savings_goals"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings_goals" ADD CONSTRAINT "savings_goals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings_goals" ADD CONSTRAINT "savings_goals_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings_goals" ADD CONSTRAINT "savings_goals_manual_account_id_manual_accounts_id_fk" FOREIGN KEY ("manual_account_id") REFERENCES "public"."manual_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "goal_bookings_goal_id_idx" ON "goal_bookings" USING btree ("goal_id");--> statement-breakpoint
CREATE INDEX "goal_bookings_booking_id_idx" ON "goal_bookings" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "goal_rejections_booking_id_idx" ON "goal_rejections" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "savings_goals_user_id_idx" ON "savings_goals" USING btree ("user_id");