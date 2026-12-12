-- The allocation is inserted while both documents still hold their pre-allocation balances.
CREATE FUNCTION crm_capture_credit_allocation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  cn credit_notes%ROWTYPE;
  inv invoices%ROWTYPE;
BEGIN
  IF current_setting('crm.accounting_skip_capture', true) = 'on' THEN RETURN NULL; END IF;
  SELECT * INTO STRICT cn FROM credit_notes WHERE workspace_id=NEW.workspace_id AND id=NEW.credit_note_id;
  SELECT * INTO STRICT inv FROM invoices WHERE workspace_id=NEW.workspace_id AND id=NEW.invoice_id;
  IF cn.currency <> inv.currency THEN RAISE EXCEPTION 'Credit allocation currency mismatch'; END IF;
  INSERT INTO accounting_events(workspace_id,source_id,source_type,voucher,posting_date,currency,exchange_rate_micros,effects)
  VALUES(NEW.workspace_id,cn.id,'credit_note',cn.credit_note_number || ' · allocation',
    (NEW.created_at AT TIME ZONE 'UTC')::date,cn.currency,cn.exchange_rate_micros::text,
    jsonb_build_array(
      crm_accounting_balance_effect('customerCredit',-cn.remaining_minor,NEW.amount_minor-cn.remaining_minor)
        || jsonb_build_object('allocationId',NEW.id,'rateMicros',cn.exchange_rate_micros::text),
      crm_accounting_balance_effect('receivable',inv.balance_due_minor,inv.balance_due_minor-NEW.amount_minor)
        || jsonb_build_object('invoiceId',inv.id,'rateMicros',inv.exchange_rate_micros::text)));
  RETURN NULL;
END $$;
--> statement-breakpoint
DROP TRIGGER crm_accounting_credit_allocation ON credit_allocations;
--> statement-breakpoint
CREATE TRIGGER crm_accounting_credit_allocation AFTER INSERT ON credit_allocations
FOR EACH ROW EXECUTE FUNCTION crm_capture_credit_allocation();
--> statement-breakpoint
-- Keep the original invoice rate on the event. Cash follows the receipt's own
-- remaining amount, so successive refunds release exactly the cash first booked.
CREATE FUNCTION crm_capture_payment_fx() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  rate text;
  remaining bigint;
  delta bigint;
  invoice uuid;
BEGIN
  IF current_setting('crm.accounting_skip_capture', true) = 'on' THEN RETURN NEW; END IF;
  SELECT metadata_json->>'settlementRateMicros',amount_minor-refunded_minor+COALESCE((metadata_json->>'settlementOffsetMinor')::bigint,0),invoice_id
    INTO rate,remaining,invoice FROM payments WHERE workspace_id=NEW.workspace_id AND id=NEW.source_id AND provider='manual';
  IF rate IS NOT NULL THEN
    delta := (NEW.effects#>>'{0,amount}')::bigint;
    NEW.effects := jsonb_set(NEW.effects,'{0}',
      crm_accounting_balance_effect(NEW.effects#>>'{0,account}',remaining-delta,remaining)
      || jsonb_build_object('rateMicros',rate,'invoiceId',invoice));
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER crm_payment_fx BEFORE INSERT ON accounting_events
FOR EACH ROW WHEN (NEW.source_type='payment') EXECUTE FUNCTION crm_capture_payment_fx();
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
        CASE WHEN payment->>'settlementRateMicros' IS NULL THEN
          public.crm_accounting_balance_effect(CASE WHEN payment->>'method' = 'cash' THEN 'cash' ELSE 'bank' END, outstanding, next_outstanding)
        ELSE jsonb_build_object('account',CASE WHEN payment->>'method'='cash' THEN 'cash' ELSE 'bank' END,
          'amount',(-((payment->>'amountMinor')::bigint))::text,'allocationId',payment->>'requestId','rateMicros',payment->>'settlementRateMicros') END)
    );
    outstanding := next_outstanding;
  END LOOP;
  RETURN NULL;
END
$$;
