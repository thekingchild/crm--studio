CREATE TABLE "brokerage_collections" (
	"workspace_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"setup_revision" integer NOT NULL,
	"policy_id" uuid,
	"request_id" uuid NOT NULL,
	"digest" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"action" text NOT NULL,
	"bank_hash" text,
	"event_id" uuid,
	"receipt" text,
	"credit" text,
	"snapshot_enc" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brokerage_collections_workspace_id_collection_id_revision_pk" PRIMARY KEY("workspace_id","collection_id","revision")
);
--> statement-breakpoint
ALTER TABLE "brokerage_events" ALTER COLUMN "policy_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "brokerage_events" ALTER COLUMN "customer_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "brokerage_events" ALTER COLUMN "insurer_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "brokerage_events" ADD COLUMN "origin_id" uuid;--> statement-breakpoint
ALTER TABLE "brokerage_events" ADD COLUMN "allocated_minor" bigint;--> statement-breakpoint
ALTER TABLE "brokerage_collections" ADD CONSTRAINT "brokerage_collections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brokerage_collections" ADD CONSTRAINT "brokerage_collections_event_id_brokerage_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."brokerage_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_collection_request_uidx" ON "brokerage_collections" USING btree ("workspace_id","request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_bank_reference_uidx" ON "brokerage_collections" USING btree ("workspace_id","bank_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_receipt_number_uidx" ON "brokerage_collections" USING btree ("workspace_id","receipt");--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_credit_number_uidx" ON "brokerage_collections" USING btree ("workspace_id","credit");--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_collection_event_uidx" ON "brokerage_collections" USING btree ("workspace_id","event_id");--> statement-breakpoint
CREATE INDEX "brokerage_collection_policy_idx" ON "brokerage_collections" USING btree ("workspace_id","policy_id");--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_allocation_origin_uidx" ON "brokerage_events" USING btree ("workspace_id","origin_id");--> statement-breakpoint
ALTER TABLE "brokerage_events" ADD CONSTRAINT "brokerage_allocation_scope" CHECK (("brokerage_events"."kind"='unmatched' and "brokerage_events"."policy_id" is null and "brokerage_events"."customer_id" is null and "brokerage_events"."insurer_id" is null)
      or ("brokerage_events"."kind"<>'unmatched' and "brokerage_events"."policy_id" is not null and "brokerage_events"."customer_id" is not null and "brokerage_events"."insurer_id" is not null));