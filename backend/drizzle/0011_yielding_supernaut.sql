ALTER TABLE "accounts" ALTER COLUMN "login_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "account_access" ADD COLUMN "granted_by" uuid;--> statement-breakpoint
ALTER TABLE "account_access" ADD COLUMN "granted_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "depot_access" ADD COLUMN "granted_by" uuid;--> statement-breakpoint
ALTER TABLE "depot_access" ADD COLUMN "granted_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "manual_account_access" ADD COLUMN "granted_by" uuid;--> statement-breakpoint
ALTER TABLE "manual_account_access" ADD COLUMN "granted_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "account_access" ADD CONSTRAINT "account_access_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depot_access" ADD CONSTRAINT "depot_access_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_account_access" ADD CONSTRAINT "manual_account_access_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;