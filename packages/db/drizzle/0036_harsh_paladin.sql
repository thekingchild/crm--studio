CREATE TABLE "tax_review_versions" (
	"workspace_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"request_id" uuid NOT NULL,
	"snapshot" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tax_review_versions" ADD CONSTRAINT "tax_review_versions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tax_review_version_uidx" ON "tax_review_versions" USING btree ("workspace_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "tax_review_request_uidx" ON "tax_review_versions" USING btree ("workspace_id","request_id");