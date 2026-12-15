DROP POLICY IF EXISTS production_sheet_options_filling_read
  ON public.production_sheet_options;
CREATE POLICY production_sheet_options_filling_read
  ON public.production_sheet_options
  FOR SELECT
  TO authenticated
  USING (public.has_app_role('admin', 'filling', 'inventory_viewer'));

DROP POLICY IF EXISTS production_sheet_options_filling_manage
  ON public.production_sheet_options;
CREATE POLICY production_sheet_options_filling_manage
  ON public.production_sheet_options
  FOR ALL
  TO authenticated
  USING (public.has_app_role('admin', 'filling', 'inventory_viewer'))
  WITH CHECK (public.has_app_role('admin', 'filling', 'inventory_viewer'));

NOTIFY pgrst, 'reload schema';
