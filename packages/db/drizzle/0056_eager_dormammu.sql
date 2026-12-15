CREATE TABLE "brokerage_books" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"client_bank_id" uuid NOT NULL,
	"client_fingerprint" text NOT NULL,
	"office_fingerprint" text NOT NULL,
	"office_account_id" uuid NOT NULL,
	"controls" jsonb NOT NULL,
	"currency" text NOT NULL,
	"setup_revision" integer NOT NULL,
	CONSTRAINT "brokerage_books_client_bank_id_unique" UNIQUE("client_bank_id")
);
--> statement-breakpoint
CREATE TABLE "brokerage_deliveries" (
	"workspace_id" uuid NOT NULL,
	"event_id" uuid PRIMARY KEY NOT NULL,
	"document_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "brokerage_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"client_bank_id" uuid NOT NULL,
	"setup_revision" integer NOT NULL,
	"policy_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"insurer_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"request_id" uuid NOT NULL,
	"digest" text NOT NULL,
	"evidence_hash" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"posting_date" date NOT NULL,
	"kind" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"lines" jsonb NOT NULL,
	"journal_id" uuid,
	"document" jsonb
);
--> statement-breakpoint
ALTER TABLE "brokerage_books" ADD CONSTRAINT "brokerage_books_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brokerage_deliveries" ADD CONSTRAINT "brokerage_deliveries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brokerage_deliveries" ADD CONSTRAINT "brokerage_deliveries_event_id_brokerage_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."brokerage_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brokerage_events" ADD CONSTRAINT "brokerage_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_document_version_uidx" ON "brokerage_deliveries" USING btree ("workspace_id","document_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_post_request_uidx" ON "brokerage_events" USING btree ("workspace_id","request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_evidence_uidx" ON "brokerage_events" USING btree ("workspace_id","evidence_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_policy_revision_uidx" ON "brokerage_events" USING btree ("workspace_id","policy_id","revision");--> statement-breakpoint
CREATE INDEX "brokerage_insurer_idx" ON "brokerage_events" USING btree ("workspace_id","insurer_id","policy_id");--> statement-breakpoint
CREATE INDEX "brokerage_effective_idx" ON "brokerage_events" USING btree ("workspace_id","posting_date");