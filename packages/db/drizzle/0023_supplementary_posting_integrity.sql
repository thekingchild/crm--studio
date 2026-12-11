ALTER TABLE "expenses" ADD COLUMN "booked_exchange_rate_micros" bigint;
--> statement-breakpoint
UPDATE "expenses" expense
SET booked_exchange_rate_micros = (
  SELECT event.exchange_rate_micros::bigint FROM "accounting_events" event
  WHERE event.workspace_id = expense.workspace_id AND event.source_type = 'expense' AND event.source_id = expense.id
  ORDER BY event.created_at, event.id LIMIT 1
)
WHERE expense.status IN ('approved', 'reimbursed');
--> statement-breakpoint
-- Historical opening journals for rows without a captured rate use this cutover rate.
UPDATE "expenses" expense
SET booked_exchange_rate_micros = wc.exchange_rate_micros
FROM "workspace_currencies" wc
WHERE expense.status IN ('approved', 'reimbursed') AND expense.booked_exchange_rate_micros IS NULL
  AND wc.workspace_id = expense.workspace_id AND wc.code = expense.currency;
--> statement-breakpoint
CREATE FUNCTION crm_book_expense_exchange_rate() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  base_currency text;
BEGIN
  IF NEW.booked_exchange_rate_micros IS NULL AND NEW.status IN ('approved', 'reimbursed') THEN
    SELECT COALESCE(s.currency, w.default_currency) INTO base_currency
    FROM public.workspaces w LEFT JOIN public.accounting_settings s ON s.workspace_id = w.id
    WHERE w.id = NEW.workspace_id;
    SELECT wc.exchange_rate_micros INTO NEW.booked_exchange_rate_micros
    FROM public.workspace_currencies wc WHERE wc.workspace_id = NEW.workspace_id AND wc.code = NEW.currency AND wc.exchange_rate_micros > 0;
    IF NEW.currency = base_currency THEN NEW.booked_exchange_rate_micros := 1000000; END IF;
    IF NEW.booked_exchange_rate_micros IS NULL AND current_setting('crm.accounting_skip_capture', true) IS DISTINCT FROM 'on' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'expense_booked_exchange_rate_required',
        MESSAGE = 'Configure an exchange rate for this expense currency before approval or payment.';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER crm_book_expense_exchange_rate BEFORE INSERT OR UPDATE ON expenses
FOR EACH ROW EXECUTE FUNCTION crm_book_expense_exchange_rate();
--> statement-breakpoint
CREATE FUNCTION crm_accounting_balance_effect(account text, before_minor bigint, after_minor bigint) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT
SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object('account', account, 'amount', (after_minor - before_minor)::text,
    'balanceBefore', before_minor::text, 'balanceAfter', after_minor::text)
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION crm_capture_accounting_event() RETURNS trigger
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
  control_before bigint;
  control_after bigint;
  invoice_before bigint;
BEGIN
  IF current_setting('crm.accounting_skip_capture', true) = 'on' OR
     NOT EXISTS (SELECT 1 FROM public.workspaces w WHERE w.id = event_workspace) THEN
    RETURN NULL;
  END IF;
  CASE TG_TABLE_NAME
    WHEN 'invoices', 'credit_notes' THEN
      old_active := COALESCE(previous_row->>'status' NOT IN ('draft', 'void'), false);
      new_active := COALESCE(current_row->>'status' NOT IN ('draft', 'void'), false);
      amount := (CASE WHEN new_active THEN (current_row->>'total_minor')::bigint ELSE 0 END) -
                (CASE WHEN old_active THEN (previous_row->>'total_minor')::bigint ELSE 0 END);
      tax_amount := (CASE WHEN new_active THEN (current_row->>'tax_total_minor')::bigint ELSE 0 END) -
                    (CASE WHEN old_active THEN (previous_row->>'tax_total_minor')::bigint ELSE 0 END);
      IF amount = 0 AND tax_amount = 0 THEN RETURN NULL; END IF;
      posting_date := CASE WHEN old_active THEN current_date ELSE (record_row->>'issue_date')::date END;
      IF TG_TABLE_NAME = 'invoices' THEN
        control_before := CASE WHEN old_active THEN (previous_row->>'balance_due_minor')::bigint ELSE 0 END;
        control_after := CASE WHEN new_active THEN (current_row->>'balance_due_minor')::bigint ELSE 0 END;
        source_type := 'invoice';
        voucher := record_row->>'invoice_number';
        effects := jsonb_build_array(
          public.crm_accounting_balance_effect('receivable', control_before, control_after),
          jsonb_build_object('account', 'revenue', 'amount', (tax_amount - amount)::text),
          jsonb_build_object('account', 'taxPayable', 'amount', (-tax_amount)::text));
      ELSE
        control_before := CASE WHEN old_active THEN -(previous_row->>'remaining_minor')::bigint ELSE 0 END;
        control_after := CASE WHEN new_active THEN -(current_row->>'remaining_minor')::bigint ELSE 0 END;
        source_type := 'credit_note';
        voucher := record_row->>'credit_note_number';
        effects := jsonb_build_array(
          jsonb_build_object('account', 'return', 'amount', (amount - tax_amount)::text),
          jsonb_build_object('account', 'taxPayable', 'amount', tax_amount::text),
          public.crm_accounting_balance_effect('customerCredit', control_before, control_after));
      END IF;
    WHEN 'payments' THEN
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
      SELECT i.exchange_rate_micros, i.balance_due_minor INTO currency_rate, control_before FROM public.invoices i
      WHERE i.id = (record_row->>'invoice_id')::uuid AND i.workspace_id = event_workspace;
      IF record_row->'metadata_json'->>'unappliedCapture' = 'true' THEN
        currency_rate := (record_row->'metadata_json'->>'captureExchangeRateMicros')::bigint;
        control_before := CASE WHEN old_active THEN (previous_row->>'refunded_minor')::bigint - (previous_row->>'amount_minor')::bigint ELSE 0 END;
      END IF;
      control_after := control_before + refund_amount - amount;
      cash_account := CASE WHEN record_row->>'method' = 'cash' THEN 'cash'
                           WHEN record_row->>'provider' IN ('paystack', 'flutterwave') THEN 'clearing' ELSE 'bank' END;
      posting_date := CASE WHEN amount = 0 THEN COALESCE(((record_row->>'refunded_at')::timestamptz AT TIME ZONE 'UTC')::date, current_date)
                      ELSE (record_row->>'payment_date')::date END;
      effects := jsonb_build_array(
        CASE WHEN fee_amount = 0 THEN public.crm_accounting_balance_effect(cash_account, -control_before, -control_after)
             ELSE jsonb_build_object('account', cash_account, 'amount', (amount - refund_amount - fee_amount)::text) END,
        public.crm_accounting_balance_effect(
          CASE WHEN record_row->'metadata_json'->>'unappliedCapture' = 'true' THEN 'customerCredit' ELSE 'receivable' END,
          control_before, control_after),
        jsonb_build_object('account', 'fee', 'amount', fee_amount::text));
    WHEN 'credit_allocations', 'credit_refunds' THEN
      IF TG_OP <> 'INSERT' THEN RETURN NULL; END IF;
      amount := (record_row->>'amount_minor')::bigint;
      source_type := 'credit_note';
      source_id := (record_row->>'credit_note_id')::uuid;
      SELECT cn.currency, cn.exchange_rate_micros, cn.credit_note_number, -cn.remaining_minor
      INTO currency_code, currency_rate, voucher, control_before
      FROM public.credit_notes cn WHERE cn.id = source_id AND cn.workspace_id = event_workspace;
      control_after := control_before + amount;
      IF TG_TABLE_NAME = 'credit_allocations' THEN
        SELECT i.balance_due_minor INTO invoice_before FROM public.invoices i
        WHERE i.id = (record_row->>'invoice_id')::uuid AND i.workspace_id = event_workspace;
        voucher := voucher || ' · allocation';
        posting_date := ((record_row->>'created_at')::timestamptz AT TIME ZONE 'UTC')::date;
        effects := jsonb_build_array(
          public.crm_accounting_balance_effect('customerCredit', control_before, control_after),
          public.crm_accounting_balance_effect('receivable', invoice_before, invoice_before - amount));
      ELSE
        voucher := voucher || ' · refund';
        cash_account := CASE WHEN record_row->>'payment_mode' = 'cash' THEN 'cash' ELSE 'bank' END;
        posting_date := (record_row->>'refund_date')::date;
        effects := jsonb_build_array(
          public.crm_accounting_balance_effect('customerCredit', control_before, control_after),
          public.crm_accounting_balance_effect(cash_account, -control_before, -control_after));
      END IF;
    WHEN 'expenses' THEN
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
      currency_rate := (record_row->>'booked_exchange_rate_micros')::bigint;
    ELSE
      RETURN NULL;
  END CASE;
  INSERT INTO public.accounting_events (workspace_id, source_id, source_type, voucher, posting_date, currency, exchange_rate_micros, effects)
  VALUES (event_workspace, source_id, source_type, voucher, posting_date, currency_code, currency_rate::text, effects);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION crm_capture_vendor_payment() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  payment jsonb;
  outstanding bigint;
  next_outstanding bigint;
BEGIN
  IF current_setting('crm.accounting_skip_capture', true) = 'on' THEN RETURN NULL; END IF;
  SELECT NEW.amount_minor - COALESCE(SUM((value->>'amountMinor')::bigint), 0) INTO outstanding
  FROM jsonb_array_elements(OLD.vendor_payments_json);
  FOR payment IN SELECT value FROM jsonb_array_elements(NEW.vendor_payments_json)
    WITH ORDINALITY AS items(value, ord) WHERE ord > jsonb_array_length(OLD.vendor_payments_json) ORDER BY ord
  LOOP
    next_outstanding := outstanding - (payment->>'amountMinor')::bigint;
    INSERT INTO public.accounting_events (workspace_id, source_id, source_type, voucher, posting_date, currency, exchange_rate_micros, effects)
    VALUES (
      NEW.workspace_id, NEW.id, 'expense', payment->>'reference', (payment->>'postingDate')::date, NEW.currency, NEW.booked_exchange_rate_micros::text,
      jsonb_build_array(
        public.crm_accounting_balance_effect('payable', -outstanding, -next_outstanding),
        public.crm_accounting_balance_effect(CASE WHEN payment->>'method' = 'cash' THEN 'cash' ELSE 'bank' END, outstanding, next_outstanding))
    );
    outstanding := next_outstanding;
  END LOOP;
  RETURN NULL;
END
$$;
