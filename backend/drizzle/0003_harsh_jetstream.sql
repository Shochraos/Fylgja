CREATE TABLE "depot_holdings" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "depot_holdings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"statement_id" bigint NOT NULL,
	"position" integer NOT NULL,
	"isin" text,
	"wkn" text,
	"name" text,
	"quantity" numeric NOT NULL,
	"quantity_kind" text NOT NULL,
	"price" numeric,
	"price_kind" text,
	"price_currency" char(3),
	"price_date" date,
	"value_minor" bigint,
	"value_currency" char(3),
	"acquisition_price" numeric,
	"acquisition_currency" char(3),
	CONSTRAINT "depot_holdings_statement_position_unique" UNIQUE("statement_id","position"),
	CONSTRAINT "depot_holdings_identity_check" CHECK ("depot_holdings"."isin" is not null or "depot_holdings"."wkn" is not null),
	CONSTRAINT "depot_holdings_position_check" CHECK ("depot_holdings"."position" >= 1),
	CONSTRAINT "depot_holdings_quantity_kind_check" CHECK ("depot_holdings"."quantity_kind" in ('units', 'nominal')),
	CONSTRAINT "depot_holdings_price_check" CHECK (("depot_holdings"."price" is null and "depot_holdings"."price_kind" is null and "depot_holdings"."price_currency" is null) or ("depot_holdings"."price" is not null and "depot_holdings"."price_kind" is not null and "depot_holdings"."price_kind" = 'amount' and "depot_holdings"."price_currency" is not null) or ("depot_holdings"."price" is not null and "depot_holdings"."price_kind" is not null and "depot_holdings"."price_kind" = 'percent' and "depot_holdings"."price_currency" is null)),
	CONSTRAINT "depot_holdings_value_check" CHECK (("depot_holdings"."value_minor" is null) = ("depot_holdings"."value_currency" is null)),
	CONSTRAINT "depot_holdings_acquisition_check" CHECK (("depot_holdings"."acquisition_price" is null) = ("depot_holdings"."acquisition_currency" is null))
);
--> statement-breakpoint
CREATE TABLE "depot_statements" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "depot_statements_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"depot_id" uuid NOT NULL,
	"statement_date" date NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"total_minor" bigint,
	"total_currency" char(3),
	"holding_count" integer NOT NULL,
	CONSTRAINT "depot_statements_total_check" CHECK (("depot_statements"."total_minor" is null) = ("depot_statements"."total_currency" is null)),
	CONSTRAINT "depot_statements_count_check" CHECK ("depot_statements"."holding_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "depots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"depot_key" text NOT NULL,
	"bank_code" char(8) NOT NULL,
	"depot_number" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"login_id" uuid NOT NULL,
	CONSTRAINT "depots_depot_key_unique" UNIQUE("depot_key")
);
--> statement-breakpoint
ALTER TABLE "depot_holdings" ADD CONSTRAINT "depot_holdings_statement_id_depot_statements_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."depot_statements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depot_statements" ADD CONSTRAINT "depot_statements_depot_id_depots_id_fk" FOREIGN KEY ("depot_id") REFERENCES "public"."depots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depots" ADD CONSTRAINT "depots_login_id_bank_logins_id_fk" FOREIGN KEY ("login_id") REFERENCES "public"."bank_logins"("id") ON DELETE no action ON UPDATE no action;