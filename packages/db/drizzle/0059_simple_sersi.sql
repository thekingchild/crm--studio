CREATE TABLE "brokerage_commissions" (
	"workspace_id" uuid NOT NULL,
	"policy_id" uuid,
	"revision" integer NOT NULL,
	"setup_revision" integer NOT NULL,
	"request_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"digest" text NOT NULL,
	"action" text NOT NULL,
	"rule_version" integer,
	"effective_on" date NOT NULL,
	"event_id" uuid,
	"snapshot_enc" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brokerage_commissions_workspace_id_request_id_pk" PRIMARY KEY("workspace_id","request_id")
);
--> statement-breakpoint
ALTER TABLE "brokerage_events" ADD COLUMN "commission" jsonb;--> statement-breakpoint
ALTER TABLE "brokerage_commissions" ADD CONSTRAINT "brokerage_commissions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brokerage_commissions" ADD CONSTRAINT "brokerage_commissions_event_id_brokerage_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."brokerage_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_rule_revision_uidx" ON "brokerage_commissions" USING btree ("workspace_id","revision") WHERE "brokerage_commissions"."policy_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_commission_revision_uidx" ON "brokerage_commissions" USING btree ("workspace_id","policy_id","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_commission_event_uidx" ON "brokerage_commissions" USING btree ("workspace_id","event_id");