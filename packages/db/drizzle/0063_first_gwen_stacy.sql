CREATE TABLE "brokerage_outbox" (
	"workspace_id" uuid NOT NULL,
	"stream" text NOT NULL,
	"revision" integer NOT NULL,
	"request_id" uuid NOT NULL,
	"actor_id" uuid,
	"digest" text NOT NULL,
	"snapshot_enc" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "brokerage_outbox_workspace_id_stream_revision_pk" PRIMARY KEY("workspace_id","stream","revision")
);
--> statement-breakpoint
ALTER TABLE "brokerage_outbox" ADD CONSTRAINT "brokerage_outbox_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "brokerage_outbox_request_uidx" ON "brokerage_outbox" USING btree ("workspace_id","request_id");