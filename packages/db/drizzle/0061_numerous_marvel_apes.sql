CREATE TABLE "brokerage_corrections" (
	"workspace_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"policy_id" uuid NOT NULL,
	"setup_revision" integer NOT NULL,
	"request_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"action" text NOT NULL,
	"digest" text NOT NULL,
	"plan" jsonb,
	"event_ids" uuid[] NOT NULL,
	"snapshot_enc" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "brokerage_corrections_workspace_id_case_id_revision_pk" PRIMARY KEY("workspace_id","case_id","revision")
);
--> statement-breakpoint
ALTER TABLE "brokerage_events" ADD COLUMN "adjustment" jsonb;--> statement-breakpoint
ALTER TABLE "brokerage_corrections" ADD CONSTRAINT "brokerage_corrections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_correction_request_uidx" ON "brokerage_corrections" USING btree ("workspace_id","request_id");--> statement-breakpoint
CREATE INDEX "brokerage_correction_policy_idx" ON "brokerage_corrections" USING btree ("workspace_id","policy_id");