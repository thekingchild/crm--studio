ALTER TABLE "credit_allocations" ADD COLUMN "historical_import" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "historical_import" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE FUNCTION crm_capture_accounting_event() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  current_row jsonb := CASE WHEN TG_OP = 'DELETE' THEN '{}'::jsonb ELSE to_jsonb(NEW) END;
  previous_row jsonb := CASE WHEN TG_OP = 'INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  record_row jsonb := CASE WHEN TG_OP = 'DELETE' THEN previous_row ELSE current_row END;
  event_workspace uuid := (record_row->>'workspace_id')::uuid;
  source_id uuid := (record_row->>'id')::uuid;
  source_type text;
  voucher text;
  posting_date date;
  currency_code text := record_row->>'currency';
  currency_rate bigint := (record_row->>'exchange_rate_micros')::bigint;
  amount bigint := 0;
  tax_amount bigint := 0;
  refund_amount bigint := 0;
  fee_amount bigint := 0;
  reimbursement_amount bigint := 0;
  cash_account text;
  old_active boolean;
  new_active boolean;
  effects jsonb;
BEGIN
  IF current_setting('crm.accounting_skip_capture', true) = 'on' OR
     NOT EXISTS (SELECT 1 FROM public.workspaces w WHERE w.id = event_workspace) THEN
    RETURN NULL;
  END IF;
  CASE TG_TABLE_NAME
    WHEN 'invoices', 'credit_notes' THEN
      IF record_row->>'legacy_perfex_id' IS NOT NULL THEN RETURN NULL; END IF;
      old_active := COALESCE(previous_row->>'status' NOT IN ('draft', 'void'), false);
      new_active := COALESCE(current_row->>'status' NOT IN ('draft', 'void'), false);
      amount := (CASE WHEN new_active THEN (current_row->>'total_minor')::bigint ELSE 0 END) -
                (CASE WHEN old_active THEN (previous_row->>'total_minor')::bigint ELSE 0 END);
      tax_amount := (CASE WHEN new_active THEN (current_row->>'tax_total_minor')::bigint ELSE 0 END) -
                    (CASE WHEN old_active THEN (previous_row->>'tax_total_minor')::bigint ELSE 0 END);
      IF amount = 0 AND tax_amount = 0 THEN RETURN NULL; END IF;
      posting_date := CASE WHEN old_active THEN current_date ELSE (record_row->>'issue_date')::date END;
      IF TG_TABLE_NAME = 'invoices' THEN
        source_type := 'invoice';
        voucher := record_row->>'invoice_number';
        effects := jsonb_build_array(
          jsonb_build_object('account', 'receivable', 'amount', amount::text),
          jsonb_build_object('account', 'revenue', 'amount', (tax_amount - amount)::text),
          jsonb_build_object('account', 'taxPayable', 'amount', (-tax_amount)::text));
      ELSE
        source_type := 'credit_note';
        voucher := record_row->>'credit_note_number';
        effects := jsonb_build_array(
          jsonb_build_object('account', 'return', 'amount', (amount - tax_amount)::text),
          jsonb_build_object('account', 'taxPayable', 'amount', tax_amount::text),
          jsonb_build_object('account', 'customerCredit', 'amount', (-amount)::text));
      END IF;
    WHEN 'payments' THEN
      IF record_row->>'legacy_perfex_id' IS NOT NULL OR record_row->'metadata_json'->>'historicalImport' = 'true' THEN RETURN NULL; END IF;
      old_active := COALESCE(previous_row->>'status' IN ('succeeded', 'partially_refunded', 'refunded'), false);
      new_active := COALESCE(current_row->>'status' IN ('succeeded', 'partially_refunded', 'refunded'), false);
      amount := (CASE WHEN new_active THEN (current_row->>'amount_minor')::bigint ELSE 0 END) -
                (CASE WHEN old_active THEN (previous_row->>'amount_minor')::bigint ELSE 0 END);
      refund_amount := COALESCE((current_row->>'refunded_minor')::bigint, 0) - COALESCE((previous_row->>'refunded_minor')::bigint, 0);
      fee_amount := (CASE WHEN new_active THEN (current_row->>'fee_minor')::bigint ELSE 0 END) -
                    (CASE WHEN old_active THEN (previous_row->>'fee_minor')::bigint ELSE 0 END);
      IF amount = 0 AND refund_amount = 0 AND fee_amount = 0 THEN RETURN NULL; END IF;
      source_type := 'payment';
      voucher := COALESCE(record_row->>'receipt_number', record_row->>'reference');
      SELECT i.exchange_rate_micros INTO currency_rate FROM public.invoices i
      WHERE i.id = (record_row->>'invoice_id')::uuid AND i.workspace_id = event_workspace;
      cash_account := CASE WHEN record_row->>'method' = 'cash' THEN 'cash'
                           WHEN record_row->>'provider' IN ('paystack', 'flutterwave') THEN 'clearing' ELSE 'bank' END;
      posting_date := CASE WHEN amount = 0 THEN COALESCE((record_row->>'refunded_at')::timestamptz::date, current_date)
                      ELSE (record_row->>'payment_date')::date END;
      effects := jsonb_build_array(
        jsonb_build_object('account', cash_account, 'amount', (amount - refund_amount - fee_amount)::text),
        jsonb_build_object('account', 'receivable', 'amount', (refund_amount - amount)::text),
        jsonb_build_object('account', 'fee', 'amount', fee_amount::text));
    WHEN 'credit_allocations', 'credit_refunds' THEN
      IF TG_OP <> 'INSERT' OR record_row->>'historical_import' = 'true' THEN RETURN NULL; END IF;
      amount := (record_row->>'amount_minor')::bigint;
      source_type := 'credit_note';
      source_id := (record_row->>'credit_note_id')::uuid;
      IF TG_TABLE_NAME = 'credit_allocations' THEN
        SELECT cn.currency, cn.exchange_rate_micros, cn.credit_note_number || ' · allocation'
        INTO currency_code, currency_rate, voucher FROM public.credit_notes cn WHERE cn.id = source_id AND cn.workspace_id = event_workspace;
        cash_account := 'receivable';
        posting_date := (record_row->>'created_at')::timestamptz::date;
      ELSE
        SELECT cn.currency, cn.exchange_rate_micros, cn.credit_note_number || ' · refund'
        INTO currency_code, currency_rate, voucher FROM public.credit_notes cn WHERE cn.id = source_id AND cn.workspace_id = event_workspace;
        cash_account := CASE WHEN record_row->>'payment_mode' = 'cash' THEN 'cash' ELSE 'bank' END;
        posting_date := (record_row->>'refund_date')::date;
      END IF;
      effects := jsonb_build_array(
        jsonb_build_object('account', 'customerCredit', 'amount', amount::text),
        jsonb_build_object('account', cash_account, 'amount', (-amount)::text));
    WHEN 'expenses' THEN
      IF record_row->>'historical_import' = 'true' THEN RETURN NULL; END IF;
      old_active := COALESCE(previous_row->>'status' IN ('approved', 'reimbursed'), false);
      new_active := COALESCE(current_row->>'status' IN ('approved', 'reimbursed'), false);
      amount := (CASE WHEN new_active THEN (current_row->>'amount_minor')::bigint ELSE 0 END) -
                (CASE WHEN old_active THEN (previous_row->>'amount_minor')::bigint ELSE 0 END);
      tax_amount := (CASE WHEN new_active THEN (current_row->>'tax_amount_minor')::bigint ELSE 0 END) -
                    (CASE WHEN old_active THEN (previous_row->>'tax_amount_minor')::bigint ELSE 0 END);
      reimbursement_amount := (CASE WHEN current_row->>'status' = 'reimbursed' THEN (current_row->>'amount_minor')::bigint ELSE 0 END) -
                              (CASE WHEN previous_row->>'status' = 'reimbursed' THEN (previous_row->>'amount_minor')::bigint ELSE 0 END);
      IF amount = 0 AND tax_amount = 0 AND reimbursement_amount = 0 THEN RETURN NULL; END IF;
      source_type := 'expense';
      voucher := COALESCE(NULLIF(record_row->>'reference', ''), 'EXP-' || source_id::text);
      cash_account := CASE WHEN record_row->>'payment_mode' = 'accounts_payable' THEN 'payable'
                           WHEN record_row->>'payment_mode' = 'cash' THEN 'cash' ELSE 'bank' END;
      posting_date := CASE WHEN old_active THEN current_date ELSE (record_row->>'expense_date')::date END;
      IF record_row->>'reimbursable' = 'true' THEN
        effects := jsonb_build_array(
          jsonb_build_object('account', 'expense', 'amount', (amount - tax_amount)::text),
          jsonb_build_object('account', 'taxReceivable', 'amount', tax_amount::text),
          jsonb_build_object('account', 'reimbursement', 'amount', (reimbursement_amount - amount)::text),
          jsonb_build_object('account', cash_account, 'amount', (-reimbursement_amount)::text));
      ELSE
        effects := jsonb_build_array(
          jsonb_build_object('account', 'expense', 'amount', (amount - tax_amount)::text),
          jsonb_build_object('account', 'taxReceivable', 'amount', tax_amount::text),
          jsonb_build_object('account', cash_account, 'amount', (-amount)::text));
      END IF;
      SELECT wc.exchange_rate_micros INTO currency_rate FROM public.workspace_currencies wc
      WHERE wc.workspace_id = event_workspace AND wc.code = currency_code;
    ELSE
      RETURN NULL;
  END CASE;
  INSERT INTO public.accounting_events (workspace_id, source_id, source_type, voucher, posting_date, currency, exchange_rate_micros, effects)
  VALUES (event_workspace, source_id, source_type, voucher, posting_date, currency_code, currency_rate::text, effects);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER crm_accounting_invoice AFTER INSERT OR UPDATE OR DELETE ON invoices
FOR EACH ROW EXECUTE FUNCTION crm_capture_accounting_event();
--> statement-breakpoint
CREATE TRIGGER crm_accounting_payment AFTER INSERT OR UPDATE OR DELETE ON payments
FOR EACH ROW EXECUTE FUNCTION crm_capture_accounting_event();
--> statement-breakpoint
CREATE TRIGGER crm_accounting_credit_note AFTER INSERT OR UPDATE OR DELETE ON credit_notes
FOR EACH ROW EXECUTE FUNCTION crm_capture_accounting_event();
--> statement-breakpoint
CREATE TRIGGER crm_accounting_credit_allocation AFTER INSERT ON credit_allocations
FOR EACH ROW EXECUTE FUNCTION crm_capture_accounting_event();
--> statement-breakpoint
CREATE TRIGGER crm_accounting_credit_refund AFTER INSERT ON credit_refunds
FOR EACH ROW EXECUTE FUNCTION crm_capture_accounting_event();
--> statement-breakpoint
CREATE TRIGGER crm_accounting_expense AFTER INSERT OR UPDATE OR DELETE ON expenses
FOR EACH ROW EXECUTE FUNCTION crm_capture_accounting_event();
