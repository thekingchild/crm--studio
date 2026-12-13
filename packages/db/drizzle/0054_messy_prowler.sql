ALTER TABLE "sessions" ADD COLUMN "push_endpoint_enc" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "push_endpoint_hash" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_push_endpoint_hash_unique" UNIQUE("push_endpoint_hash");