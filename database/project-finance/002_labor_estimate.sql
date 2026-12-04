-- Add a separate category; existing labor entries remain actual wages.
BEGIN;

ALTER TABLE project_finance.entries
  DROP CONSTRAINT entries_kind_check,
  ADD CONSTRAINT entries_kind_check CHECK (kind IN ('revenue', 'material', 'labor_estimate', 'labor', 'other'));

COMMIT;
