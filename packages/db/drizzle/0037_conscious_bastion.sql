CREATE TABLE "tax_policies" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL,
	"policy" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "credit_notes" ADD COLUMN "live_tax" jsonb;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "live_tax" jsonb;--> statement-breakpoint
ALTER TABLE "tax_policies" ADD CONSTRAINT "tax_policies_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX tax_invoice_request ON invoices (workspace_id, (live_tax->>'requestId')) WHERE live_tax IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX tax_credit_request ON credit_notes (workspace_id, (live_tax->>'requestId')) WHERE live_tax IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX tax_credit_source ON credit_notes (workspace_id,source_invoice_id) WHERE live_tax IS NOT NULL AND status <> 'void';
--> statement-breakpoint
CREATE UNIQUE INDEX tax_certificate_number ON payments (workspace_id, lower(metadata_json#>>'{withholding,certificate,number}')) WHERE metadata_json#>>'{withholding,certificate,number}' IS NOT NULL;
--> statement-breakpoint
-- Refine only new events backed by an immutable tax document. Existing capture
-- owns the source lifecycle (including voids), period handling and event IDs.
CREATE FUNCTION crm_split_live_tax() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog,public AS $$
DECLARE
  mapping text;
  settlement jsonb;
  deduction bigint;
  cash_delta bigint;
  control_before bigint;
BEGIN
  IF current_setting('crm.accounting_skip_capture', true) = 'on' THEN RETURN NEW; END IF;
  IF NEW.source_type='invoice' THEN
    SELECT live_tax#>>'{rules,vatAccountId}' INTO mapping FROM invoices WHERE workspace_id=NEW.workspace_id AND id=NEW.source_id;
  ELSIF NEW.source_type='credit_note' THEN
    SELECT live_tax#>>'{rules,vatAccountId}' INTO mapping FROM credit_notes WHERE workspace_id=NEW.workspace_id AND id=NEW.source_id;
  ELSIF NEW.source_type='payment' THEN
    SELECT p.metadata_json->'withholding' INTO settlement FROM payments p JOIN invoices i ON i.workspace_id=p.workspace_id AND i.id=p.invoice_id
      WHERE p.workspace_id=NEW.workspace_id AND p.id=NEW.source_id AND p.provider='manual' AND i.live_tax IS NOT NULL;
    IF settlement IS NOT NULL THEN
      cash_delta := (NEW.effects#>>'{0,amount}')::bigint;
      deduction := (settlement->>'withheldMinor')::bigint * sign(cash_delta);
      control_before := (NEW.effects#>>'{1,balanceBefore}')::bigint;
      IF abs(cash_delta)+abs(deduction) <> (settlement->>'grossMinor')::bigint THEN
        RAISE EXCEPTION 'Reverse the complete withholding receipt';
      END IF;
      NEW.effects := jsonb_build_array(NEW.effects->0,
        crm_accounting_balance_effect('receivable',control_before,control_before-cash_delta-deduction),
        jsonb_build_object('account','tax:'||(settlement->>'accountId'),'amount',deduction::text));
    END IF;
  END IF;
  IF mapping IS NOT NULL THEN
    SELECT jsonb_agg(CASE WHEN leg->>'account'='taxPayable' THEN jsonb_set(leg,'{account}',to_jsonb('tax:'||mapping)) ELSE leg END ORDER BY n)
    INTO NEW.effects FROM jsonb_array_elements(NEW.effects) WITH ORDINALITY AS legs(leg,n);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER crm_live_tax_split BEFORE INSERT ON accounting_events FOR EACH ROW EXECUTE FUNCTION crm_split_live_tax();
