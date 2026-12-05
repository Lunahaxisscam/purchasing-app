CREATE TABLE public.customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (btrim(name) <> ''),
  contact_name text,
  phone text,
  email text,
  address text,
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (btrim(code) <> ''),
  name text NOT NULL CHECK (btrim(name) <> ''),
  customer_id uuid REFERENCES public.customers(id),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DONE')),
  contract_value numeric NOT NULL DEFAULT 0 CHECK (contract_value >= 0 AND contract_value < 'Infinity'::numeric),
  closed_at timestamptz,
  closed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'DONE') = (closed_at IS NOT NULL)),
  CHECK (closed_at IS NOT NULL OR closed_by IS NULL)
);

CREATE INDEX projects_customer ON public.projects (customer_id);

CREATE TABLE public.vendors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (btrim(name) <> ''),
  contact_name text,
  phone text,
  email text,
  address text,
  bank_name text,
  bank_account_number text,
  bank_account_holder text,
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sku text UNIQUE CHECK (sku IS NULL OR btrim(sku) <> ''),
  name text NOT NULL CHECK (btrim(name) <> ''),
  unit text NOT NULL CHECK (btrim(unit) <> ''),
  category text,
  reference_price numeric CHECK (reference_price >= 0 AND reference_price < 'Infinity'::numeric),
  current_stock numeric NOT NULL DEFAULT 0 CHECK (current_stock >= 0 AND current_stock < 'Infinity'::numeric),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Lock the project row through commit so closing and new procurement cannot race.
CREATE FUNCTION purchasing_private.require_active_project(project uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF project IS NULL THEN RETURN; END IF;
  PERFORM 1 FROM public.projects WHERE id = project AND status = 'ACTIVE' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Project % does not exist or is DONE', project USING ERRCODE = '23514';
  END IF;
END;
$$;
