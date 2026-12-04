-- Apply only to the new, dedicated PostgreSQL database. No imports or seeds.
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.projects') IS NOT NULL THEN
    RAISE EXCEPTION 'Project Finance must use a separate database, not the main app database';
  END IF;
END;
$$;

CREATE SCHEMA project_finance;
REVOKE ALL ON SCHEMA project_finance FROM PUBLIC;

CREATE TABLE project_finance.settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  starts_on date NOT NULL
);
INSERT INTO project_finance.settings (starts_on)
VALUES ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date);

CREATE TABLE project_finance.entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('revenue', 'material', 'labor', 'other')),
  entry_date date NOT NULL,
  amount bigint NOT NULL CHECK (amount BETWEEN 1 AND 999999999999999),
  reference text NOT NULL CHECK (char_length(btrim(reference)) BETWEEN 1 AND 100),
  description text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 300),
  actor_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  request_id uuid NOT NULL UNIQUE,
  reverses_id bigint UNIQUE REFERENCES project_finance.entries(id)
);
CREATE INDEX project_finance_entries_project_idx ON project_finance.entries (project_id, id DESC);

CREATE FUNCTION project_finance.block_entry_rewrite() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Project Finance ledger is append-only; record a reversal instead';
END;
$$;
CREATE TRIGGER ledger_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON project_finance.entries
FOR EACH STATEMENT EXECUTE FUNCTION project_finance.block_entry_rewrite();

COMMIT;
