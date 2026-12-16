CREATE POLICY parties_inventory_viewer_insert
  ON public.parties
  FOR INSERT
  TO authenticated
  WITH CHECK (public.has_app_role('inventory_viewer'));

CREATE POLICY parties_inventory_viewer_update
  ON public.parties
  FOR UPDATE
  TO authenticated
  USING (public.has_app_role('inventory_viewer'))
  WITH CHECK (public.has_app_role('inventory_viewer'));

CREATE POLICY products_inventory_viewer_insert
  ON public.products
  FOR INSERT
  TO authenticated
  WITH CHECK (public.has_app_role('inventory_viewer'));

CREATE POLICY products_inventory_viewer_update
  ON public.products
  FOR UPDATE
  TO authenticated
  USING (public.has_app_role('inventory_viewer'))
  WITH CHECK (public.has_app_role('inventory_viewer'));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'parties'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.parties;
  END IF;
END;
$$;
