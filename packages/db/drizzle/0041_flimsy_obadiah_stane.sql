CREATE TABLE "accounting_asset_events" (
	"workspace_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"request_id" uuid NOT NULL,
	"event" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "accounting_asset_events" ADD CONSTRAINT "accounting_asset_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "asset_revision_uidx" ON "accounting_asset_events" USING btree ("workspace_id","asset_id","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_request_uidx" ON "accounting_asset_events" USING btree ("workspace_id","request_id");