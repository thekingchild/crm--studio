ALTER TABLE "email_piping_configs" ADD COLUMN "last_polled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "email_piping_configs" ADD COLUMN "last_poll_error" text;