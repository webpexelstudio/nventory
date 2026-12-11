ALTER TABLE public.transportation_rents
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.transportation_rents
  ALTER COLUMN created_by SET DEFAULT auth.uid();

CREATE OR REPLACE FUNCTION public.set_transportation_rent_creator()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    NEW.created_by := auth.uid();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_transportation_rent_creator() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_transportation_rent_creator() TO authenticated;

DROP TRIGGER IF EXISTS transportation_rents_set_creator ON public.transportation_rents;
CREATE TRIGGER transportation_rents_set_creator
  BEFORE INSERT ON public.transportation_rents
  FOR EACH ROW EXECUTE FUNCTION public.set_transportation_rent_creator();

DROP POLICY IF EXISTS transportation_rents_transport_read ON public.transportation_rents;
CREATE POLICY transportation_rents_transport_read
  ON public.transportation_rents
  FOR SELECT
  TO authenticated
  USING (
    owner_scope = 'warehouse'
    AND created_by = (SELECT auth.uid())
    AND public.has_app_role('transport')
  );

DROP POLICY IF EXISTS transportation_rents_transport_insert ON public.transportation_rents;
CREATE POLICY transportation_rents_transport_insert
  ON public.transportation_rents
  FOR INSERT
  TO authenticated
  WITH CHECK (
    owner_scope = 'warehouse'
    AND created_by = (SELECT auth.uid())
    AND public.has_app_role('transport')
  );

NOTIFY pgrst, 'reload schema';
