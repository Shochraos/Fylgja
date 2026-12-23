CREATE TABLE "balance_forecasts" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"accounts_key" text NOT NULL,
	"model" text NOT NULL,
	"made_at" timestamp with time zone NOT NULL,
	"history_from" date NOT NULL,
	"through" date NOT NULL,
	"low_minor" bigint[] NOT NULL,
	"middle_minor" bigint[] NOT NULL,
	"high_minor" bigint[] NOT NULL,
	"miss_count" integer NOT NULL,
	"miss_minor" bigint,
	CONSTRAINT "balance_forecasts_low_check" CHECK (cardinality("balance_forecasts"."low_minor") = 180),
	CONSTRAINT "balance_forecasts_middle_check" CHECK (cardinality("balance_forecasts"."middle_minor") = 180),
	CONSTRAINT "balance_forecasts_high_check" CHECK (cardinality("balance_forecasts"."high_minor") = 180),
	CONSTRAINT "balance_forecasts_miss_count_check" CHECK ("balance_forecasts"."miss_count" between 0 and 6),
	CONSTRAINT "balance_forecasts_miss_check" CHECK (("balance_forecasts"."miss_count" = 0) = ("balance_forecasts"."miss_minor" is null))
);
--> statement-breakpoint
CREATE TABLE "recurring_choices" (
	"user_id" uuid NOT NULL,
	"payment_id" text NOT NULL,
	"account_id" uuid NOT NULL,
	"choice" text NOT NULL,
	CONSTRAINT "recurring_choices_user_id_payment_id_pk" PRIMARY KEY("user_id","payment_id"),
	CONSTRAINT "recurring_choices_choice_check" CHECK ("recurring_choices"."choice" in ('confirmed', 'dismissed'))
);
--> statement-breakpoint
ALTER TABLE "forecast_assumptions" DROP CONSTRAINT "forecast_assumptions_spending_basis_check";--> statement-breakpoint
UPDATE "forecast_assumptions" SET "spending_basis" = 'automatic' WHERE "spending_basis" = '3m';--> statement-breakpoint
ALTER TABLE "balance_forecasts" ADD CONSTRAINT "balance_forecasts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_choices" ADD CONSTRAINT "recurring_choices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_choices" ADD CONSTRAINT "recurring_choices_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recurring_choices_account_id_idx" ON "recurring_choices" USING btree ("account_id");--> statement-breakpoint
ALTER TABLE "forecast_assumptions" ADD CONSTRAINT "forecast_assumptions_spending_basis_check" CHECK ("forecast_assumptions"."spending_basis" in ('automatic', 'lastMonth', '3m', '12m'));