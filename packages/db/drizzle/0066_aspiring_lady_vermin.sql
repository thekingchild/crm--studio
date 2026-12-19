ALTER TABLE "accounting_journals" ADD COLUMN "entry_type" text;--> statement-breakpoint
ALTER TABLE "accounting_journals" ADD COLUMN "reference_number" text;--> statement-breakpoint
ALTER TABLE "accounting_journals" ADD COLUMN "reference_date" date;--> statement-breakpoint
ALTER TABLE "accounting_journals" ADD COLUMN "clearance_date" date;--> statement-breakpoint
CREATE UNIQUE INDEX "accounting_manual_voucher_uidx" ON "accounting_journals" USING btree ("workspace_id","voucher") WHERE "accounting_journals"."source_type" = 'journal';