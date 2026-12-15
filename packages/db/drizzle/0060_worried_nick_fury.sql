CREATE TABLE "brokerage_transfers" (
	"workspace_id" uuid NOT NULL,
	"transfer_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"request_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"setup_revision" integer NOT NULL,
	"action" text NOT NULL,
	"kind" text NOT NULL,
	"fingerprint" text NOT NULL,
	"digest" text NOT NULL,
	"allocations" jsonb NOT NULL,
	"bank_hash" text,
	"advice" text,
	"snapshot_enc" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brokerage_transfers_workspace_id_transfer_id_revision_pk" PRIMARY KEY("workspace_id","transfer_id","revision")
);
--> statement-breakpoint
ALTER TABLE "brokerage_events" ADD COLUMN "settlement" jsonb;--> statement-breakpoint
ALTER TABLE "brokerage_transfers" ADD CONSTRAINT "brokerage_transfers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_transfer_request_uidx" ON "brokerage_transfers" USING btree ("workspace_id","request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_transfer_bank_uidx" ON "brokerage_transfers" USING btree ("workspace_id","bank_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_advice_uidx" ON "brokerage_transfers" USING btree ("workspace_id","advice");