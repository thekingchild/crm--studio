ALTER TABLE "credit_notes" ADD COLUMN "funding_account" text;
--> statement-breakpoint
CREATE FUNCTION crm_route_funded_credit_posting() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  funding text;
BEGIN
  IF NEW.source_type <> 'credit_note' OR NOT NEW.effects @> '[{"account":"return"}]'::jsonb THEN
    RETURN NEW;
  END IF;
  SELECT note.funding_account INTO funding
  FROM public.credit_notes note
  WHERE note.id = NEW.source_id AND note.workspace_id = NEW.workspace_id
    AND note.funding_account IN ('cash', 'bank');
  IF funding IS NOT NULL THEN
    SELECT jsonb_agg(
      CASE WHEN effect->>'account' = 'return' THEN jsonb_set(effect, '{account}', to_jsonb(funding)) ELSE effect END
      ORDER BY position
    ) INTO NEW.effects
    FROM jsonb_array_elements(NEW.effects) WITH ORDINALITY AS entry(effect, position);
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER accounting_funded_credit_posting
BEFORE INSERT ON "accounting_events"
FOR EACH ROW EXECUTE FUNCTION crm_route_funded_credit_posting();
