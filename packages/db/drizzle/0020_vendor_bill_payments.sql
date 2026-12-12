ALTER TABLE "expenses" ADD COLUMN "due_on" date;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "vendor_payments_json" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
CREATE FUNCTION crm_capture_vendor_payment() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  payment jsonb;
  booked_rate text;
BEGIN
  IF current_setting('crm.accounting_skip_capture', true) = 'on' THEN RETURN NULL; END IF;
  SELECT e.exchange_rate_micros INTO booked_rate FROM public.accounting_events e
  WHERE e.workspace_id = NEW.workspace_id AND e.source_type = 'expense' AND e.source_id = NEW.id
  ORDER BY e.created_at, e.id LIMIT 1;
  IF booked_rate IS NULL THEN
    SELECT wc.exchange_rate_micros::text INTO booked_rate FROM public.workspace_currencies wc
    WHERE wc.workspace_id = NEW.workspace_id AND wc.code = NEW.currency;
  END IF;
  FOR payment IN SELECT value FROM jsonb_array_elements(NEW.vendor_payments_json)
    WITH ORDINALITY AS items(value, ord) WHERE ord > jsonb_array_length(OLD.vendor_payments_json)
  LOOP
    INSERT INTO public.accounting_events (workspace_id, source_id, source_type, voucher, posting_date, currency, exchange_rate_micros, effects)
    VALUES (
      NEW.workspace_id, NEW.id, 'expense', payment->>'reference', (payment->>'postingDate')::date, NEW.currency, booked_rate,
      jsonb_build_array(
        jsonb_build_object('account', 'payable', 'amount', payment->>'amountMinor'),
        jsonb_build_object('account', CASE WHEN payment->>'method' = 'cash' THEN 'cash' ELSE 'bank' END,
          'amount', '-' || (payment->>'amountMinor')))
    );
  END LOOP;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER crm_accounting_vendor_payment AFTER UPDATE OF vendor_payments_json ON expenses
FOR EACH ROW WHEN (OLD.vendor_payments_json IS DISTINCT FROM NEW.vendor_payments_json)
EXECUTE FUNCTION crm_capture_vendor_payment();
