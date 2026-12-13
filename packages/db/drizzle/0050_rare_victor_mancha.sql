CREATE TABLE "subscription_prices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"version" integer NOT NULL,
	"currency" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"frequency" text NOT NULL,
	"interval_count" integer NOT NULL,
	"trial_days" integer NOT NULL,
	"renewal" text NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "subscription_price_id" uuid;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "subscription_start_date" date;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "first_bill_date" date;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "source_contract_id" uuid;--> statement-breakpoint
ALTER TABLE "subscription_prices" ADD CONSTRAINT "subscription_prices_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_prices" ADD CONSTRAINT "subscription_prices_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_price_version" ON "subscription_prices" USING btree ("workspace_id","name","version");--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD CONSTRAINT "recurring_invoices_subscription_price_id_subscription_prices_id_fk" FOREIGN KEY ("subscription_price_id") REFERENCES "public"."subscription_prices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_activation" ON "recurring_invoices" USING btree ("workspace_id","customer_id","subscription_price_id","subscription_start_date");--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_contract" ON "recurring_invoices" USING btree ("workspace_id","source_contract_id");