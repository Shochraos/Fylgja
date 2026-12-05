CREATE TABLE "bank_login_listing" (
	"login_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"entry_kind" text NOT NULL,
	"iban" text,
	"depot_number" text,
	"currency" char(3),
	"bank_kind" text,
	"supported" boolean NOT NULL,
	"listed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "bank_login_listing_login_id_position_pk" PRIMARY KEY("login_id","position"),
	CONSTRAINT "bank_login_listing_position_check" CHECK ("bank_login_listing"."position" >= 1),
	CONSTRAINT "bank_login_listing_entry_kind_check" CHECK ("bank_login_listing"."entry_kind" in ('account', 'depot')),
	CONSTRAINT "bank_login_listing_bank_kind_check" CHECK ("bank_login_listing"."bank_kind" in ('checking', 'savings', 'depot', 'creditCard')),
	CONSTRAINT "bank_login_listing_entry_check" CHECK (("bank_login_listing"."entry_kind" = 'account' and "bank_login_listing"."iban" is not null and "bank_login_listing"."depot_number" is null) or ("bank_login_listing"."entry_kind" = 'depot' and "bank_login_listing"."depot_number" is not null))
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "display_name" text;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "bank_logins" ADD COLUMN "label" text DEFAULT 'ING' NOT NULL;--> statement-breakpoint
ALTER TABLE "bank_logins" ADD COLUMN "credentials_ciphertext" "bytea";--> statement-breakpoint
ALTER TABLE "bank_logins" ADD COLUMN "approval_needed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bank_logins" ADD COLUMN "last_run_kind" text;--> statement-breakpoint
ALTER TABLE "bank_logins" ADD COLUMN "last_run_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bank_logins" ADD COLUMN "last_run_finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bank_logins" ADD COLUMN "last_run_result" text;--> statement-breakpoint
ALTER TABLE "bank_logins" ADD COLUMN "last_run_reason" text;--> statement-breakpoint
ALTER TABLE "bank_logins" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "depots" ADD COLUMN "display_name" text;--> statement-breakpoint
ALTER TABLE "depots" ADD COLUMN "last_run_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "depots" ADD COLUMN "last_result" text;--> statement-breakpoint
ALTER TABLE "depots" ADD COLUMN "last_reason" text;--> statement-breakpoint
ALTER TABLE "bank_login_listing" ADD CONSTRAINT "bank_login_listing_login_id_bank_logins_id_fk" FOREIGN KEY ("login_id") REFERENCES "public"."bank_logins"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bank_logins_user_id_idx" ON "bank_logins" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_kind_check" CHECK ("accounts"."kind" in ('checking', 'savings', 'creditCard'));--> statement-breakpoint
ALTER TABLE "bank_logins" ADD CONSTRAINT "bank_logins_last_run_kind_check" CHECK ("bank_logins"."last_run_kind" in ('listing', 'sync'));