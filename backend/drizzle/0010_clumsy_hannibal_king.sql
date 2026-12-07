CREATE TABLE "manual_account_access" (
	"account_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	CONSTRAINT "manual_account_access_account_id_user_id_pk" PRIMARY KEY("account_id","user_id"),
	CONSTRAINT "manual_account_access_role_check" CHECK ("manual_account_access"."role" in ('owner', 'viewer'))
);
--> statement-breakpoint
CREATE TABLE "manual_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bank_id" uuid,
	"display_name" text NOT NULL,
	"kind" text NOT NULL,
	"currency" char(3) NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "manual_accounts_kind_check" CHECK ("manual_accounts"."kind" in ('checking', 'savings', 'securities', 'creditCard', 'cash')),
	CONSTRAINT "manual_accounts_currency_check" CHECK ("manual_accounts"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "manual_banks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "manual_entries" (
	"account_id" uuid NOT NULL,
	"day" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"paid_in_minor" bigint,
	"entered_at" timestamp with time zone NOT NULL,
	CONSTRAINT "manual_entries_account_id_day_pk" PRIMARY KEY("account_id","day"),
	CONSTRAINT "manual_entries_amount_check" CHECK ("manual_entries"."amount_minor" between -1000000000000000 and 1000000000000000),
	CONSTRAINT "manual_entries_paid_in_check" CHECK ("manual_entries"."paid_in_minor" is null or "manual_entries"."paid_in_minor" between 0 and 1000000000000000)
);
--> statement-breakpoint
ALTER TABLE "manual_account_access" ADD CONSTRAINT "manual_account_access_account_id_manual_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."manual_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_account_access" ADD CONSTRAINT "manual_account_access_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_accounts" ADD CONSTRAINT "manual_accounts_bank_id_manual_banks_id_fk" FOREIGN KEY ("bank_id") REFERENCES "public"."manual_banks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_banks" ADD CONSTRAINT "manual_banks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_entries" ADD CONSTRAINT "manual_entries_account_id_manual_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."manual_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "manual_account_access_user_id_idx" ON "manual_account_access" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "manual_accounts_bank_id_idx" ON "manual_accounts" USING btree ("bank_id");--> statement-breakpoint
CREATE INDEX "manual_banks_user_id_idx" ON "manual_banks" USING btree ("user_id");