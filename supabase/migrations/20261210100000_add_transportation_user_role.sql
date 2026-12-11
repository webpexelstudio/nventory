ALTER TABLE public.user_profiles
  DROP CONSTRAINT IF EXISTS user_profiles_role_check;

ALTER TABLE public.user_profiles
  ADD CONSTRAINT user_profiles_role_check
  CHECK (role IN ('admin', 'warehouse', 'inventory_viewer', 'filling', 'transport', 'client'));

DROP POLICY IF EXISTS parties_transport_read ON public.parties;
CREATE POLICY parties_transport_read
  ON public.parties
  FOR SELECT
  TO authenticated
  USING (public.has_app_role('transport'));

DROP POLICY IF EXISTS transportation_rents_transport_read ON public.transportation_rents;
CREATE POLICY transportation_rents_transport_read
  ON public.transportation_rents
  FOR SELECT
  TO authenticated
  USING (
    owner_scope = 'warehouse'
    AND public.has_app_role('transport')
  );

DROP POLICY IF EXISTS transportation_rents_transport_insert ON public.transportation_rents;
CREATE POLICY transportation_rents_transport_insert
  ON public.transportation_rents
  FOR INSERT
  TO authenticated
  WITH CHECK (
    owner_scope = 'warehouse'
    AND public.has_app_role('transport')
  );

DROP POLICY IF EXISTS transportation_drivers_transport_read ON public.transportation_drivers;
CREATE POLICY transportation_drivers_transport_read
  ON public.transportation_drivers
  FOR SELECT
  TO authenticated
  USING (public.has_app_role('transport'));

DROP POLICY IF EXISTS transportation_drivers_transport_insert ON public.transportation_drivers;
CREATE POLICY transportation_drivers_transport_insert
  ON public.transportation_drivers
  FOR INSERT
  TO authenticated
  WITH CHECK (public.has_app_role('transport'));

DROP POLICY IF EXISTS transportation_trip_details_transport_read ON public.transportation_trip_details;
CREATE POLICY transportation_trip_details_transport_read
  ON public.transportation_trip_details
  FOR SELECT
  TO authenticated
  USING (public.has_app_role('transport'));

DROP POLICY IF EXISTS transportation_vehicles_transport_read ON public.transportation_vehicles;
CREATE POLICY transportation_vehicles_transport_read
  ON public.transportation_vehicles
  FOR SELECT
  TO authenticated
  USING (public.has_app_role('transport'));

NOTIFY pgrst, 'reload schema';
