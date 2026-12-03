CREATE TABLE "bank_logins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"login_key" text NOT NULL,
	"bank_code" char(8) NOT NULL,
	"auth_halted" boolean DEFAULT false NOT NULL,
	"session_ciphertext" "bytea",
	"run_started_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "bank_logins_login_key_unique" UNIQUE("login_key")
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "login_id" uuid;--> statement-breakpoint
INSERT INTO "bank_logins" ("login_key", "bank_code", "auth_halted", "session_ciphertext", "updated_at")
SELECT "accounts"."bank_code"::text, "accounts"."bank_code", coalesce(bool_or("sync_state"."auth_halted"), false), NULL, now()
FROM "accounts" LEFT JOIN "sync_state" ON "sync_state"."account_id" = "accounts"."id"
GROUP BY "accounts"."bank_code";--> statement-breakpoint
UPDATE "accounts" SET "login_id" = "bank_logins"."id" FROM "bank_logins" WHERE "bank_logins"."login_key" = "accounts"."bank_code"::text;--> statement-breakpoint
ALTER TABLE "accounts" ALTER COLUMN "login_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_login_id_bank_logins_id_fk" FOREIGN KEY ("login_id") REFERENCES "public"."bank_logins"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_state" DROP COLUMN "auth_halted";--> statement-breakpoint
ALTER TABLE "sync_state" DROP COLUMN "session_ciphertext";
