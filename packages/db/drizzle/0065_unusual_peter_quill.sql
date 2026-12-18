CREATE TABLE "document_activity" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"document_id" uuid NOT NULL,
	"actor_id" uuid,
	"action" text NOT NULL,
	"changes" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "credit_notes" ADD COLUMN "posting_account_id" uuid;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "posting_account_id" uuid;--> statement-breakpoint
ALTER TABLE "recurring_invoices" ADD COLUMN "posting_account_id" uuid;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "posting_account_id" uuid;--> statement-breakpoint
ALTER TABLE "reminders" ADD COLUMN "subscription_id" uuid;--> statement-breakpoint
ALTER TABLE "reminders" ADD COLUMN "on_hold" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "document_activity" ADD CONSTRAINT "document_activity_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_activity_lookup" ON "document_activity" USING btree ("workspace_id","kind","document_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "reminder_subscription_idx" ON "reminders" USING btree ("workspace_id","author_id","subscription_id");
--> statement-breakpoint
-- Preserve the named effect for FX and tax. Capture the selected ledger in the source transaction.
CREATE FUNCTION crm_route_document_event() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  destination uuid;
  role_name text;
BEGIN
  IF current_setting('crm.accounting_skip_capture',true)='on' THEN RETURN NEW; END IF;
  CASE NEW.source_type
    WHEN 'invoice' THEN
      SELECT posting_account_id INTO destination FROM invoices WHERE workspace_id=NEW.workspace_id AND id=NEW.source_id;
      role_name:='revenue';
    WHEN 'credit_note' THEN
      SELECT posting_account_id INTO destination FROM credit_notes WHERE workspace_id=NEW.workspace_id AND id=NEW.source_id;
      role_name:='return';
    WHEN 'expense' THEN
      SELECT posting_account_id INTO destination FROM expenses WHERE workspace_id=NEW.workspace_id AND id=NEW.source_id;
      role_name:='expense';
  END CASE;
  IF destination IS NOT NULL THEN
    SELECT jsonb_agg(CASE WHEN leg->>'account'=role_name THEN leg||jsonb_build_object('ledgerId',destination) ELSE leg END ORDER BY idx)
      INTO NEW.effects FROM jsonb_array_elements(NEW.effects) WITH ORDINALITY AS parts(leg,idx);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER crm_zzz_document_route BEFORE INSERT ON accounting_events FOR EACH ROW
  WHEN (NEW.source_type IN ('invoice','credit_note','expense')) EXECUTE FUNCTION crm_route_document_event();
--> statement-breakpoint
-- Coordinate selection with chart edits and verify the workspace even on non-HTTP writes.
CREATE FUNCTION crm_check_document_account() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog,public AS $$
BEGIN
  IF NEW.posting_account_id IS NULL OR current_setting('crm.accounting_skip_capture',true)='on' THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('accounting:'||NEW.workspace_id::text,0));
  PERFORM 1 FROM accounting_accounts a JOIN accounting_settings s ON s.workspace_id=a.workspace_id
    WHERE a.workspace_id=NEW.workspace_id AND a.id=NEW.posting_account_id
    AND NOT a.is_group AND NOT a.archived AND a.system_key IS NULL
    AND (a.currency IS NULL OR a.currency=s.currency)
    AND NOT COALESCE((s.channel_map->'feeIds') ? a.id::text,false)
    AND a.account_class=CASE WHEN TG_TABLE_NAME='expenses' THEN 'expense' ELSE 'income' END;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid document posting account' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER crm_check_document_account BEFORE INSERT OR UPDATE OF posting_account_id ON invoices FOR EACH ROW EXECUTE FUNCTION crm_check_document_account();
--> statement-breakpoint
CREATE TRIGGER crm_check_document_account BEFORE INSERT OR UPDATE OF posting_account_id ON credit_notes FOR EACH ROW EXECUTE FUNCTION crm_check_document_account();
--> statement-breakpoint
CREATE TRIGGER crm_check_document_account BEFORE INSERT OR UPDATE OF posting_account_id ON recurring_invoices FOR EACH ROW EXECUTE FUNCTION crm_check_document_account();
--> statement-breakpoint
CREATE TRIGGER crm_check_document_account BEFORE INSERT OR UPDATE OF posting_account_id ON expenses FOR EACH ROW EXECUTE FUNCTION crm_check_document_account();
--> statement-breakpoint
-- Keep only known verbs from older invoice activity. Never copy general log metadata.
INSERT INTO document_activity (workspace_id,kind,document_id,actor_id,action,changes,created_at)
SELECT workspace_id,'invoices',entity_id,actor_id,initcap(verb),'[]'::jsonb,created_at FROM activity_logs
WHERE entity_type='invoice' AND entity_id IS NOT NULL AND verb IN ('created invoice','sent invoice','voided invoice','restored invoice','recorded payment on invoice','refunded payment on invoice');
