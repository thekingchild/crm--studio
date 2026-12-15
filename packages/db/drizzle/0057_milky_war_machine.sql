CREATE TABLE "brokerage_records" (
	"workspace_id" uuid NOT NULL,
	"entity_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"kind" text NOT NULL,
	"setup_revision" integer NOT NULL,
	"customer_id" uuid,
	"request_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"digest" text NOT NULL,
	"action" text NOT NULL,
	"sequence" integer,
	"number" text,
	"snapshot_enc" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brokerage_records_workspace_id_entity_id_revision_pk" PRIMARY KEY("workspace_id","entity_id","revision")
);
--> statement-breakpoint
ALTER TABLE "brokerage_records" ADD CONSTRAINT "brokerage_records_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brokerage_records" ADD CONSTRAINT "brokerage_records_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_record_request_uidx" ON "brokerage_records" USING btree ("workspace_id","request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_debit_sequence_uidx" ON "brokerage_records" USING btree ("workspace_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_debit_number_uidx" ON "brokerage_records" USING btree ("workspace_id","number");--> statement-breakpoint
CREATE INDEX "brokerage_customer_idx" ON "brokerage_records" USING btree ("workspace_id","customer_id");