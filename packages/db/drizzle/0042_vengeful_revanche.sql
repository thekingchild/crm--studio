ALTER TABLE "accounting_settings" ADD COLUMN "channel_map" jsonb;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD COLUMN "funding_offline_method_id" uuid;--> statement-breakpoint
ALTER TABLE "credit_refunds" ADD COLUMN "bank_account_id" uuid;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "bank_account_id" uuid;
--> statement-breakpoint
-- Preserve named effects for FX and tax. Only the ledger destination changes.
CREATE FUNCTION crm_route_payment_event() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
 cfg jsonb;
 routes jsonb;
 original jsonb;
 previous_leg jsonb;
 gateway jsonb;
 provider_name text;
 offline_id text;
 bank text;
 target text;
 leg jsonb;
 result jsonb := '[]';
BEGIN
 IF current_setting('crm.accounting_skip_capture',true)='on' THEN RETURN NEW; END IF;
 SELECT channel_map INTO cfg FROM accounting_settings WHERE workspace_id=NEW.workspace_id;
 routes:=cfg->'routes';
 IF NEW.source_type='payment' THEN
   SELECT provider,offline_method_id::text INTO provider_name,offline_id FROM payments
     WHERE workspace_id=NEW.workspace_id AND id=NEW.source_id;
   SELECT effects INTO original FROM accounting_events
     WHERE workspace_id=NEW.workspace_id AND source_type='payment' AND source_id=NEW.source_id
     ORDER BY created_at,id LIMIT 1;
   IF provider_name IN ('paystack','flutterwave') THEN gateway:=routes->provider_name; END IF;
   bank:=routes->'offline'->>offline_id;
 ELSIF NEW.source_type='expense' THEN
   SELECT bank_account_id::text INTO bank FROM expenses WHERE workspace_id=NEW.workspace_id AND id=NEW.source_id;
 ELSIF NEW.source_type='credit_note' THEN
   -- Only the original funding debit follows the lump-sum receipt channel.
   -- A later independent credit refund has its own bank selection.
   IF NEW.effects @> '[{"account":"bank"}]' AND NEW.effects#>>'{1,channel}' IS NULL THEN
     SELECT routes->'offline'->>funding_offline_method_id::text INTO bank FROM credit_notes
       WHERE workspace_id=NEW.workspace_id AND id=NEW.source_id AND funding_account='bank';
   END IF;
   provider_name:=NEW.effects#>>'{1,channel}';
   IF provider_name IN ('paystack','flutterwave') THEN gateway:=routes->provider_name; END IF;
 END IF;
 FOR leg IN SELECT value FROM jsonb_array_elements(NEW.effects) LOOP
   IF leg->>'account' IN ('bank','clearing','fee') THEN
     IF original IS NOT NULL THEN
       SELECT value INTO previous_leg FROM jsonb_array_elements(original) WHERE value->>'account'=leg->>'account' LIMIT 1;
       target:=previous_leg->>'ledgerId';
       IF previous_leg ? 'settlementBankId' THEN
         leg:=leg||jsonb_build_object('settlementBankId',previous_leg->>'settlementBankId');
       END IF;
     ELSE
       target:=CASE leg->>'account' WHEN 'bank' THEN coalesce(leg->>'ledgerId',bank,routes->>'bankId')
         WHEN 'fee' THEN gateway->>'feeId' ELSE gateway->>'clearingId' END;
       IF leg->>'account'='clearing' AND gateway IS NOT NULL THEN
         leg:=leg||jsonb_build_object('settlementBankId',gateway->>'bankId');
       END IF;
     END IF;
     IF target IS NOT NULL THEN leg:=leg||jsonb_build_object('ledgerId',target); END IF;
   END IF;
   result:=result||jsonb_build_array(leg);
 END LOOP;
 NEW.effects:=result;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER crm_zz_payment_route BEFORE INSERT ON accounting_events
FOR EACH ROW WHEN (NEW.source_type IN ('payment','expense','credit_note')) EXECUTE FUNCTION crm_route_payment_event();
--> statement-breakpoint
CREATE FUNCTION crm_capture_channel_refund() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
 cn credit_notes%ROWTYPE;
 destination text;
BEGIN
 IF current_setting('crm.accounting_skip_capture',true)='on' THEN RETURN NULL; END IF;
 SELECT * INTO STRICT cn FROM credit_notes WHERE workspace_id=NEW.workspace_id AND id=NEW.credit_note_id;
 destination:=CASE WHEN NEW.payment_mode='cash' THEN 'cash' WHEN NEW.payment_mode IN ('paystack','flutterwave') THEN 'clearing' ELSE 'bank' END;
 INSERT INTO accounting_events(workspace_id,source_id,source_type,voucher,posting_date,currency,exchange_rate_micros,effects)
 VALUES(NEW.workspace_id,cn.id,'credit_note',cn.credit_note_number||' · refund',NEW.refund_date,cn.currency,cn.exchange_rate_micros::text,
 jsonb_build_array(crm_accounting_balance_effect('customerCredit',-cn.remaining_minor,NEW.amount_minor-cn.remaining_minor),
 crm_accounting_balance_effect(destination,cn.remaining_minor,cn.remaining_minor-NEW.amount_minor)
 || jsonb_strip_nulls(jsonb_build_object('channel',NEW.payment_mode,'ledgerId',NEW.bank_account_id))));
 RETURN NULL;
END $$;
--> statement-breakpoint
DROP TRIGGER crm_accounting_credit_refund ON credit_refunds;
--> statement-breakpoint
CREATE TRIGGER crm_accounting_credit_refund AFTER INSERT ON credit_refunds
FOR EACH ROW EXECUTE FUNCTION crm_capture_channel_refund();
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
          'amount',(-((payment->>'amountMinor')::bigint))::text,'allocationId',payment->>'requestId','rateMicros',payment->>'settlementRateMicros') END
        || jsonb_strip_nulls(jsonb_build_object('ledgerId',payment->>'bankAccountId')))
    );
    outstanding := next_outstanding;
  END LOOP;
  RETURN NULL;
END
$$;
