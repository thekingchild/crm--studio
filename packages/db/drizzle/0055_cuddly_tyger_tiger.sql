CREATE TABLE "brokerage_revisions" (
	"workspace_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"status" text NOT NULL,
	"action" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"digest" text NOT NULL,
	"fields" text[] NOT NULL,
	"snapshot_enc" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brokerage_revisions_workspace_id_revision_pk" PRIMARY KEY("workspace_id","revision")
);
--> statement-breakpoint
ALTER TABLE "brokerage_revisions" ADD CONSTRAINT "brokerage_revisions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_request_uidx" ON "brokerage_revisions" USING btree ("workspace_id","request_id");