CREATE TABLE "accounting_period_decisions" (
	"workspace_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"decision" jsonb NOT NULL,
	"snapshot" jsonb
);
--> statement-breakpoint
ALTER TABLE "accounting_period_decisions" ADD CONSTRAINT "accounting_period_decisions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "accounting_period_revision_uidx" ON "accounting_period_decisions" USING btree ("workspace_id","revision");