ALTER TABLE public.production_data_sheets
  ADD COLUMN IF NOT EXISTS owner_scope text;

ALTER TABLE public.production_data_sheets
  ALTER COLUMN owner_scope SET DEFAULT 'filling';

DO $$
BEGIN
  ALTER TABLE public.production_data_sheets
    DISABLE TRIGGER production_data_sheets_guard_owner_scope;

  UPDATE public.production_data_sheets
  SET owner_scope = 'filling'
  WHERE owner_scope IS NULL;

  ALTER TABLE public.production_data_sheets
    ENABLE TRIGGER production_data_sheets_guard_owner_scope;
END;
$$;

DROP POLICY IF EXISTS production_data_sheets_filling_access
  ON public.production_data_sheets;

CREATE POLICY production_data_sheets_filling_access
  ON public.production_data_sheets
  FOR ALL
  TO authenticated
  USING (
    public.has_app_role('admin', 'inventory_viewer')
    OR (
      owner_scope = 'filling'
      AND public.has_app_role('filling')
    )
  )
  WITH CHECK (
    public.has_app_role('admin', 'inventory_viewer')
    OR (
      owner_scope = 'filling'
      AND public.has_app_role('filling')
    )
  );

NOTIFY pgrst, 'reload schema';
