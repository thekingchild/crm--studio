ALTER TABLE "contacts" ADD COLUMN "whatsapp_consent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "whatsapp_consent_source" text;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "decisions_json" jsonb DEFAULT '[]'::jsonb NOT NULL;