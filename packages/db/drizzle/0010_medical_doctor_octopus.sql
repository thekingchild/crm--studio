ALTER TABLE "portal_sessions" ADD COLUMN "impersonated_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "portal_sessions" ADD COLUMN "impersonated_by_name" text;--> statement-breakpoint
ALTER TABLE "portal_sessions" ADD COLUMN "impersonated_by_email" text;--> statement-breakpoint
ALTER TABLE "portal_sessions" ADD COLUMN "impersonation_reason" text;--> statement-breakpoint
ALTER TABLE "portal_ticket_replies" ADD COLUMN "body_html" text;--> statement-breakpoint
ALTER TABLE "portal_ticket_replies" ADD COLUMN "email_message_id" text;--> statement-breakpoint
ALTER TABLE "portal_tickets" ADD COLUMN "email_references" text;--> statement-breakpoint
ALTER TABLE "portal_tickets" ADD COLUMN "email_from" text;--> statement-breakpoint
ALTER TABLE "portal_tickets" ADD COLUMN "email_to" text;--> statement-breakpoint
ALTER TABLE "portal_tickets" ADD COLUMN "description_html" text;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "from_name" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "reply_to_email" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "color" text DEFAULT '#4b5bd6' NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "default_priority" text DEFAULT 'medium' NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "auto_assign_mode" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "default_assignee_id" uuid;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "sla_policy_id" uuid;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "is_public" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "auto_reply_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "imap_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "imap_host" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "imap_port" integer DEFAULT 993 NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "imap_secure" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "imap_user" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "imap_password_enc" text;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "imap_folder" text DEFAULT 'INBOX' NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "imap_delete_after_import" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "last_polled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD COLUMN "last_poll_error" text;--> statement-breakpoint
ALTER TABLE "automation_rules" ADD COLUMN "condition_logic" text DEFAULT 'all' NOT NULL;--> statement-breakpoint
ALTER TABLE "portal_sessions" ADD CONSTRAINT "portal_sessions_impersonated_by_user_id_users_id_fk" FOREIGN KEY ("impersonated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_departments" ADD CONSTRAINT "ticket_departments_default_assignee_id_users_id_fk" FOREIGN KEY ("default_assignee_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_logs_ws_created_idx" ON "notification_delivery_logs" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "automation_runs_ws_executed_idx" ON "automation_runs" USING btree ("workspace_id","executed_at");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_ws_created_idx" ON "webhook_deliveries" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "activity_ws_created_idx" ON "activity_logs" USING btree ("workspace_id","created_at");