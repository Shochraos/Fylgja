ALTER TABLE "bank_logins" ADD COLUMN "sync_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bank_logins" ADD COLUMN "sync_time" text DEFAULT '06:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "bank_logins" ADD CONSTRAINT "bank_logins_sync_time_check" CHECK ("bank_logins"."sync_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');