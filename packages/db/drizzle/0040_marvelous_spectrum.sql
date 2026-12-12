CREATE TABLE "accounting_budgets" (
	"workspace_id" uuid NOT NULL,
	"month" text NOT NULL,
	"currency" text NOT NULL,
	"basis" text NOT NULL,
	"version" integer NOT NULL,
	"request_id" uuid NOT NULL,
	"snapshot" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "accounting_budgets" ADD CONSTRAINT "accounting_budgets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "budget_version_uidx" ON "accounting_budgets" USING btree ("workspace_id","month","currency","basis","version");--> statement-breakpoint
CREATE UNIQUE INDEX "budget_request_uidx" ON "accounting_budgets" USING btree ("workspace_id","request_id");