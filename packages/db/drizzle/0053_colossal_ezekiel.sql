CREATE TABLE "editor_drafts" (
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"editor" text NOT NULL,
	"target" text NOT NULL,
	"revision" uuid NOT NULL,
	"data" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "editor_drafts_workspace_id_user_id_editor_target_pk" PRIMARY KEY("workspace_id","user_id","editor","target")
);
--> statement-breakpoint
ALTER TABLE "editor_drafts" ADD CONSTRAINT "editor_drafts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "editor_drafts" ADD CONSTRAINT "editor_drafts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "editor_drafts_expiry_idx" ON "editor_drafts" USING btree ("expires_at");