CREATE TABLE "gateway_settlements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"payout_id" text NOT NULL,
	"payout_date" date NOT NULL,
	"currency" text NOT NULL,
	"net_minor" bigint NOT NULL,
	"imported_at" timestamp with time zone NOT NULL,
	"imported_by" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"report" jsonb NOT NULL,
	"movement_keys" jsonb NOT NULL,
	"voided" jsonb
);
--> statement-breakpoint
ALTER TABLE "gateway_settlements" ADD CONSTRAINT "gateway_settlements_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "gateway_payout_uidx" ON "gateway_settlements" USING btree ("workspace_id","provider","payout_id") WHERE "gateway_settlements"."voided" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "gateway_report_uidx" ON "gateway_settlements" USING btree ("workspace_id","fingerprint");--> statement-breakpoint
CREATE INDEX "gateway_report_history_idx" ON "gateway_settlements" USING btree ("workspace_id","imported_at");--> statement-breakpoint
CREATE INDEX "gateway_movement_keys_idx" ON "gateway_settlements" USING gin ("movement_keys");