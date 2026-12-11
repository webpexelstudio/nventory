ALTER TABLE public.user_profiles
  DROP CONSTRAINT IF EXISTS user_profiles_role_check;

ALTER TABLE public.user_profiles
  ADD CONSTRAINT user_profiles_role_check
  CHECK (
    role IN (
      'admin',
      'warehouse',
      'inventory_viewer',
      'filling',
      'transport',
      'transport_filling_requester',
      'client'
    )
  );

ALTER TABLE public.filling_requests
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.filling_requests
  ALTER COLUMN created_by SET DEFAULT auth.uid();

CREATE INDEX IF NOT EXISTS filling_requests_created_by_idx
  ON public.filling_requests (created_by);

CREATE OR REPLACE FUNCTION public.set_filling_request_creator()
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

REVOKE ALL ON FUNCTION public.set_filling_request_creator() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_filling_request_creator() TO authenticated;

DROP TRIGGER IF EXISTS filling_requests_set_creator ON public.filling_requests;
CREATE TRIGGER filling_requests_set_creator
  BEFORE INSERT ON public.filling_requests
  FOR EACH ROW EXECUTE FUNCTION public.set_filling_request_creator();

DROP POLICY IF EXISTS parties_transport_filling_requester_read ON public.parties;
CREATE POLICY parties_transport_filling_requester_read
  ON public.parties
  FOR SELECT
  TO authenticated
  USING (
    public.has_app_role('transport_filling_requester')
    AND lower(btrim(name)) IN ('nigehban', 'maxitech')
  );

DROP POLICY IF EXISTS parties_transport_filling_requester_limit ON public.parties;
CREATE POLICY parties_transport_filling_requester_limit
  ON public.parties
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (
    NOT public.has_app_role('transport_filling_requester')
    OR lower(btrim(name)) IN ('nigehban', 'maxitech')
  );

DROP POLICY IF EXISTS products_transport_filling_requester_read ON public.products;
CREATE POLICY products_transport_filling_requester_read
  ON public.products
  FOR SELECT
  TO authenticated
  USING (
    public.has_app_role('transport_filling_requester')
    AND EXISTS (
      SELECT 1
      FROM public.parties AS allowed_party
      WHERE allowed_party.id::text = products.party_id::text
        AND lower(btrim(allowed_party.name)) IN ('nigehban', 'maxitech')
    )
  );

DROP POLICY IF EXISTS products_transport_filling_requester_limit ON public.products;
CREATE POLICY products_transport_filling_requester_limit
  ON public.products
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (
    NOT public.has_app_role('transport_filling_requester')
    OR EXISTS (
      SELECT 1
      FROM public.parties AS allowed_party
      WHERE allowed_party.id::text = products.party_id::text
        AND lower(btrim(allowed_party.name)) IN ('nigehban', 'maxitech')
    )
  );

DROP POLICY IF EXISTS product_bom_transport_filling_requester_read ON public.product_bom;
CREATE POLICY product_bom_transport_filling_requester_read
  ON public.product_bom
  FOR SELECT
  TO authenticated
  USING (
    public.has_app_role('transport_filling_requester')
    AND EXISTS (
      SELECT 1
      FROM public.products AS allowed_product
      WHERE allowed_product.id::text = product_bom.product_id::text
    )
  );

DROP POLICY IF EXISTS product_bom_transport_filling_requester_limit ON public.product_bom;
CREATE POLICY product_bom_transport_filling_requester_limit
  ON public.product_bom
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (
    NOT public.has_app_role('transport_filling_requester')
    OR EXISTS (
      SELECT 1
      FROM public.products AS allowed_product
      WHERE allowed_product.id::text = product_bom.product_id::text
    )
  );

DROP POLICY IF EXISTS filling_requests_transport_filling_requester_read ON public.filling_requests;
CREATE POLICY filling_requests_transport_filling_requester_read
  ON public.filling_requests
  FOR SELECT
  TO authenticated
  USING (
    owner_scope = 'operations'
    AND created_by = (SELECT auth.uid())
    AND public.has_app_role('transport_filling_requester')
  );

DROP POLICY IF EXISTS filling_requests_transport_filling_requester_insert ON public.filling_requests;
CREATE POLICY filling_requests_transport_filling_requester_insert
  ON public.filling_requests
  FOR INSERT
  TO authenticated
  WITH CHECK (
    owner_scope = 'operations'
    AND created_by = (SELECT auth.uid())
    AND public.has_app_role('transport_filling_requester')
    AND EXISTS (
      SELECT 1
      FROM public.parties AS allowed_party
      WHERE allowed_party.id::text = filling_requests.party_id::text
        AND lower(btrim(allowed_party.name)) IN ('nigehban', 'maxitech')
    )
    AND EXISTS (
      SELECT 1
      FROM public.products AS allowed_product
      WHERE allowed_product.id::text = filling_requests.product_id::text
        AND allowed_product.party_id::text = filling_requests.party_id::text
    )
  );

DROP POLICY IF EXISTS transportation_rents_transport_read ON public.transportation_rents;
CREATE POLICY transportation_rents_transport_read
  ON public.transportation_rents
  FOR SELECT
  TO authenticated
  USING (
    owner_scope = 'warehouse'
    AND created_by = (SELECT auth.uid())
    AND public.has_app_role('transport', 'transport_filling_requester')
  );

DROP POLICY IF EXISTS transportation_rents_transport_insert ON public.transportation_rents;
CREATE POLICY transportation_rents_transport_insert
  ON public.transportation_rents
  FOR INSERT
  TO authenticated
  WITH CHECK (
    owner_scope = 'warehouse'
    AND created_by = (SELECT auth.uid())
    AND public.has_app_role('transport', 'transport_filling_requester')
  );

DROP POLICY IF EXISTS transportation_drivers_requester_read ON public.transportation_drivers;
CREATE POLICY transportation_drivers_requester_read
  ON public.transportation_drivers
  FOR SELECT
  TO authenticated
  USING (public.has_app_role('transport_filling_requester'));

DROP POLICY IF EXISTS transportation_drivers_requester_insert ON public.transportation_drivers;
CREATE POLICY transportation_drivers_requester_insert
  ON public.transportation_drivers
  FOR INSERT
  TO authenticated
  WITH CHECK (public.has_app_role('transport_filling_requester'));

DROP POLICY IF EXISTS transportation_trip_details_requester_read ON public.transportation_trip_details;
CREATE POLICY transportation_trip_details_requester_read
  ON public.transportation_trip_details
  FOR SELECT
  TO authenticated
  USING (public.has_app_role('transport_filling_requester'));

DROP POLICY IF EXISTS transportation_vehicles_requester_read ON public.transportation_vehicles;
CREATE POLICY transportation_vehicles_requester_read
  ON public.transportation_vehicles
  FOR SELECT
  TO authenticated
  USING (public.has_app_role('transport_filling_requester'));

NOTIFY pgrst, 'reload schema';
