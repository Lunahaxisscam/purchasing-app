ALTER TABLE public.boqs
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ALTER COLUMN project_id DROP NOT NULL,
  DROP CONSTRAINT IF EXISTS boqs_metadata_object,
  DROP CONSTRAINT IF EXISTS boqs_project_required_after_draft;

ALTER TABLE public.boqs
  ADD CONSTRAINT boqs_metadata_object CHECK (jsonb_typeof(metadata) = 'object'),
  ADD CONSTRAINT boqs_project_required_after_draft CHECK (status = 'DRAFT' OR project_id IS NOT NULL);

ALTER TABLE public.boq_items
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  DROP CONSTRAINT IF EXISTS boq_items_metadata_object,
  DROP CONSTRAINT IF EXISTS boq_items_qty_check;

ALTER TABLE public.boq_items
  ADD CONSTRAINT boq_items_metadata_object CHECK (jsonb_typeof(metadata) = 'object'),
  ADD CONSTRAINT boq_items_qty_check CHECK (qty >= 0 AND qty < 'Infinity'::numeric);

-- V1 formulas using full rupiah. List/detail never trust totals supplied by clients.
CREATE OR REPLACE FUNCTION purchasing_private.boq_quotation_total(base numeric, settings jsonb)
RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  WITH rates AS (
    SELECT COALESCE((settings->>'marginRate')::numeric, 0) AS rate,
      CASE WHEN settings->'taxEnabled' = 'true'::jsonb
        THEN COALESCE((settings->>'taxRate')::numeric, 0) ELSE 0 END AS tax,
      settings->>'marginMode' AS mode,
      settings->>'discountType' = 'nominal' AS nominal
  ), adjusted AS (
    SELECT CASE WHEN settings->'adjustmentEnabled' = 'false'::jsonb THEN base
      WHEN mode = 'gross' THEN base * 100 / (100 - LEAST(rate, 99))
      WHEN mode = 'markup' THEN base + CASE WHEN nominal THEN rate ELSE base * LEAST(rate, 99) / 100 END
      WHEN mode = 'discount' THEN GREATEST(0, base - CASE WHEN nominal THEN rate ELSE base * LEAST(rate, 99) / 100 END)
      ELSE base END AS before_tax, tax
    FROM rates
  )
  SELECT trim_scale(before_tax * (100 + tax) * 0.01) FROM adjusted;
$$;

REVOKE ALL ON FUNCTION purchasing_private.boq_quotation_total(numeric, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purchasing_private.boq_quotation_total(numeric, jsonb) TO service_role;
