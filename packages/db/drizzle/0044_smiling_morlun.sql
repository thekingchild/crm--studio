CREATE TABLE "mail_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"content" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mail_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"message_id" text NOT NULL,
	"ticket_id" uuid,
	"log_id" uuid,
	"sender" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"files" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"event" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "mailbox_cursors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"mailbox" text NOT NULL,
	"validity" text NOT NULL,
	"last_uid" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workflow_executions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"identity" text NOT NULL,
	"revision" integer NOT NULL,
	"due_at" timestamp with time zone,
	"execution" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "automation_rules" ADD COLUMN "timing" jsonb;--> statement-breakpoint
ALTER TABLE "automation_rules" ADD COLUMN "publisher_id" uuid;--> statement-breakpoint
ALTER TABLE "mail_files" ADD CONSTRAINT "mail_files_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_files" ADD CONSTRAINT "mail_files_receipt_id_mail_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."mail_receipts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_receipts" ADD CONSTRAINT "mail_receipts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailbox_cursors" ADD CONSTRAINT "mailbox_cursors_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_executions" ADD CONSTRAINT "workflow_executions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mail_file_part" ON "mail_files" USING btree ("workspace_id","receipt_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "mail_receipt_identity" ON "mail_receipts" USING btree ("workspace_id","message_id");--> statement-breakpoint
CREATE INDEX "mail_receipt_pending" ON "mail_receipts" USING btree ("workspace_id","processed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "mailbox_cursor_key" ON "mailbox_cursors" USING btree ("workspace_id","mailbox");--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_execution_identity" ON "workflow_executions" USING btree ("workspace_id","identity");--> statement-breakpoint
CREATE INDEX "workflow_execution_due" ON "workflow_executions" USING btree ("workspace_id","due_at");