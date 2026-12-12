CREATE TABLE "expense_approval_policies" (
	"workspace_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"bands" jsonb NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "approval_json" jsonb;--> statement-breakpoint
ALTER TABLE "expense_approval_policies" ADD CONSTRAINT "expense_approval_policies_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "expense_policy_version_idx" ON "expense_approval_policies" USING btree ("workspace_id","version");