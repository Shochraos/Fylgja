CREATE TABLE "pending_bookings" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pending_bookings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"account_id" uuid NOT NULL,
	"sync_run_id" bigint NOT NULL,
	"position" integer NOT NULL,
	"booking_date" date,
	"value_date" date,
	"amount_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"description" text,
	"bank_reference" text,
	CONSTRAINT "pending_bookings_account_position_unique" UNIQUE("account_id","position"),
	CONSTRAINT "pending_bookings_date_check" CHECK ("pending_bookings"."booking_date" is not null or "pending_bookings"."value_date" is not null),
	CONSTRAINT "pending_bookings_position_check" CHECK ("pending_bookings"."position" >= 1)
);
--> statement-breakpoint
ALTER TABLE "pending_bookings" ADD CONSTRAINT "pending_bookings_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_bookings" ADD CONSTRAINT "pending_bookings_sync_run_id_sync_runs_id_fk" FOREIGN KEY ("sync_run_id") REFERENCES "public"."sync_runs"("id") ON DELETE no action ON UPDATE no action;