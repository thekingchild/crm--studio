CREATE TABLE "finance_approval_policies" (
	"workspace_id" uuid NOT NULL,
	"action" text NOT NULL,
	"version" integer NOT NULL,
	"bands" jsonb NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_approval_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"active_key" text,
	"revision" integer DEFAULT 0 NOT NULL,
	"request" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "finance_approval_policies" ADD CONSTRAINT "finance_approval_policies_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_approval_requests" ADD CONSTRAINT "finance_approval_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_policy_version_idx" ON "finance_approval_policies" USING btree ("workspace_id","action","version");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_open_request_idx" ON "finance_approval_requests" USING btree ("workspace_id","active_key");--> statement-breakpoint
CREATE INDEX "finance_review_idx" ON "finance_approval_requests" USING btree ("workspace_id","created_at");