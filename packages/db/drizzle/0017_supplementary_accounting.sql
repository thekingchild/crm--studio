CREATE TABLE "accounting_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"number" text NOT NULL,
	"name" text NOT NULL,
	"account_class" text NOT NULL,
	"parent_id" uuid,
	"is_group" boolean DEFAULT false NOT NULL,
	"currency" text,
	"archived" boolean DEFAULT false NOT NULL,
	"system_key" text
);
--> statement-breakpoint
CREATE TABLE "accounting_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"source_type" text NOT NULL,
	"voucher" text NOT NULL,
	"posting_date" date NOT NULL,
	"currency" text NOT NULL,
	"exchange_rate_micros" text,
	"effects" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "accounting_journals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"posting_date" date NOT NULL,
	"memo" text NOT NULL,
	"status" text NOT NULL,
	"currency" text NOT NULL,
	"voucher" text NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid,
	"reversal_of_id" uuid,
	"created_by_id" uuid,
	"posted_by_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"posted_at" timestamp with time zone,
	"lines" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "accounting_settings" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"currency" text NOT NULL,
	"closed_through" date
);
--> statement-breakpoint
ALTER TABLE "accounting_accounts" ADD CONSTRAINT "accounting_accounts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounting_events" ADD CONSTRAINT "accounting_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounting_journals" ADD CONSTRAINT "accounting_journals_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounting_settings" ADD CONSTRAINT "accounting_settings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "accounting_account_number_uidx" ON "accounting_accounts" USING btree ("workspace_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "accounting_account_system_uidx" ON "accounting_accounts" USING btree ("workspace_id","system_key");--> statement-breakpoint
CREATE INDEX "accounting_events_pending_idx" ON "accounting_events" USING btree ("workspace_id","processed_at","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "accounting_journal_request_uidx" ON "accounting_journals" USING btree ("workspace_id","request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "accounting_journal_reversal_uidx" ON "accounting_journals" USING btree ("workspace_id","reversal_of_id");--> statement-breakpoint
CREATE INDEX "accounting_journal_date_idx" ON "accounting_journals" USING btree ("workspace_id","posting_date");