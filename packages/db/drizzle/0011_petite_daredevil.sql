ALTER TABLE "document_line_items" ADD COLUMN "item_type" text DEFAULT 'item' NOT NULL;--> statement-breakpoint
ALTER TABLE "estimates" ADD COLUMN "deposit_type" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "estimates" ADD COLUMN "deposit_value" bigint DEFAULT 0 NOT NULL;