CREATE TABLE "brokerage_statements" (
	"workspace_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY NOT NULL,
	"fingerprint" text NOT NULL,
	"matched" uuid[] NOT NULL,
	"snapshot_enc" text
);
--> statement-breakpoint
ALTER TABLE "brokerage_statements" ADD CONSTRAINT "brokerage_statements_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_statement_file_uidx" ON "brokerage_statements" USING btree ("workspace_id","fingerprint");