-- Keep BOQ amounts in full IDR. Design Fee is a percentage of the unadjusted subtotal.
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
      WHEN mode = 'design_fee' THEN base + base * rate * 0.01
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
