CREATE TABLE "report_schedules" (
	"report_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"revision" uuid NOT NULL,
	"version" uuid NOT NULL,
	"config" jsonb NOT NULL,
	"next_at" timestamp with time zone,
	"run_id" uuid,
	"last" jsonb,
	"expires_at" timestamp with time zone,
	"file_enc" text
);
--> statement-breakpoint
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_report_id_saved_views_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."saved_views"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "report_schedules_due" ON "report_schedules" USING btree ("workspace_id","next_at");