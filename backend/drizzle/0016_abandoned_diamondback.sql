CREATE TABLE "forecast_assumptions" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"spending_basis" text NOT NULL,
	"monthly_income_minor" bigint,
	"investment_return" numeric NOT NULL,
	"cash_warning_minor" bigint,
	CONSTRAINT "forecast_assumptions_spending_basis_check" CHECK ("forecast_assumptions"."spending_basis" in ('lastMonth', '3m', '12m'))
);
--> statement-breakpoint
CREATE TABLE "planned_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"day" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"repeat" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "planned_events_repeat_check" CHECK ("planned_events"."repeat" in ('once', 'yearly'))
);
--> statement-breakpoint
ALTER TABLE "forecast_assumptions" ADD CONSTRAINT "forecast_assumptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planned_events" ADD CONSTRAINT "planned_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "planned_events_user_id_idx" ON "planned_events" USING btree ("user_id");